import type {} from '@atcute/atproto';
import { bulkPage, discard, prepare, type Bootstrap, type BulkPage } from './bootstrap';
import { Client, ok, simpleFetchHandler } from '@atcute/client';
import { usable, type Archive, type Checkpoint, type Post, type Source } from './db';
import type { PermissionSnapshot } from '@svelte-atproto/oauth/permissions';
import { canRead, capability, checkpointKey, type BookmarkBatch, type Provider } from './bookmarks';

const appView = new Client({
	handler: simpleFetchHandler({ service: 'https://public.api.bsky.app' })
});
type Collection = Exclude<Source, 'replies'>;
const collections = {
	likes: 'app.bsky.feed.like',
	reposts: 'app.bsky.feed.repost',
	posts: 'app.bsky.feed.post'
} as const;
export interface Page {
	keys: string[];
	posts: Post[];
	cursor?: string;
	pending?: Post['uri'][];
	bookmarks?: BookmarkBatch;
	dates?: Record<string, number>;
}
export interface Sync {
	db: Archive;
	signal: AbortSignal;
	changed: (posts: Post[], progress?: string) => void;
	// UI refreshes are finite. A later Continue resumes from the committed cursor.
	pageBudget?: number;
	bootstrap?: Bootstrap;
	parentBudget?: number;
	// Fast continuation passes are for advancing history, not retrying omissions.
	continuation?: boolean;
}

// A boundary is a record, not a subject: liking the same post twice is possible.
// `head` is joined to the historical walk. A newer first record becomes head
// only after we've closed the gap. Always sample the top before either walk.
export async function collect(
	{ db, signal, changed, pageBudget = 5, bootstrap }: Sync,
	source: Collection,
	read: (
		cursor?: string,
		state?: Checkpoint,
		bulk?: Awaited<ReturnType<typeof bulkPage>>
	) => Promise<Page>,
	key: Checkpoint['source'] = source
) {
	const state = await db.checkpoint(key);
	// The original v2 tailCursor/fetchCursor did not commit with hydration.
	// Keep those fields and the snapshots, but start a bounded walk from the top.
	// The preceding atomic importer used first + cursor for its interrupted walk.
	if ('first' in state && typeof state.first === 'string' && state.cursor) {
		if (state.head) {
			state.catchup = { first: state.first, cursor: state.cursor };
			delete state.cursor;
		} else state.head = state.first;
		delete state.first;
	}
	async function commit(page: Page, pageCursor?: string, consumed?: BulkPage['source']) {
		signal.throwIfAborted();
		delete state.pending;
		delete state.pendingDates;
		if (page.pending?.length) {
			state.pending = page.pending;
			const dates = page.dates ?? {};
			state.pendingDates = Object.fromEntries(
				page.pending.filter((uri) => uri in dates).map((uri) => [uri, dates[uri]])
			);
		}
		await db.save(source, page.posts, signal, state, {
			consumed,
			bookmarks: page.bookmarks,
			dates: page.dates,
			pageCursor
		});
		changed(page.posts);
	}
	signal.throwIfAborted();
	let failure: unknown;
	const resumed = !!state.cursor || !!state.catchup;
	const top = await read(undefined, state).catch((error) => {
		signal.throwIfAborted();
		if (!resumed) throw error;
		failure = error;
	});
	let newer = false;
	if (top) {
		const first = top.keys[0] ?? '';
		const cold = state.head === undefined;
		if (state.head === undefined) {
			state.head = first;
			if (top.cursor) state.cursor = top.cursor;
			else delete state.cursor;
		} else if (!top.cursor || top.keys.includes(state.head)) {
			state.head = first || state.head;
			delete state.catchup;
		} else if (!state.catchup) {
			state.catchup = { first, cursor: top.cursor };
		} else if (top.keys.includes(state.catchup.first)) state.catchup.first = first;
		else newer = true; // Don't move the boundary past another, still unchecked gap.
		await commit(top);
		if (cold && bootstrap && source !== 'bookmarks') {
			try {
				await prepare(db, source, state, top.keys, bootstrap, signal);
			} catch {
				signal.throwIfAborted(); // Optional staging can fail, e.g. quota.
			}
		} else if (
			bootstrap &&
			source !== 'bookmarks' &&
			!state.bulk &&
			(await bulkPage(db, source, 0))
		) {
			await discard(db, source);
		}
	}

	// Alternate lanes, giving spare pages to the one still running. A bad tail
	// must not prevent a multi-page catch-up (or vice versa).
	const seen = { recent: new Set<string>(), history: new Set<string>() };
	type Lane = keyof typeof seen;
	const failed = new Set<Lane>();
	async function advance(lane: Lane, cursor: string) {
		signal.throwIfAborted();
		const bulk =
			lane === 'history' && source !== 'bookmarks' && state.bulk
				? await bulkPage(db, source, state.bulk)
				: undefined;
		if (!bulk) {
			seen[lane].add(cursor);
			// Missing local staging: resume the last real PDS cursor, not a guessed one.
			if (lane === 'history' && state.bulk && source !== 'bookmarks') {
				delete state.bulk;
				await discard(db, source);
			}
		}
		let page: Page;
		try {
			page =
				lane === 'recent'
					? await read(cursor, state)
					: await read(cursor, { ...state, head: undefined }, bulk);
		} catch (error) {
			signal.throwIfAborted();
			if (top && expired(error) && !bulk) {
				// Expired gap: rebuild from this probe. Expired history: read a
				// full first page (the probe may have hydrated only the overlap).
				if (lane === 'recent' && top.cursor) {
					state.catchup = { first: top.keys[0] ?? '', cursor: top.cursor };
					await db.meta.put(state);
				} else {
					const restart = await read(undefined, { ...state, head: undefined });
					delete state.bulk;
					state.cursor = restart.cursor;
					state.head = restart.keys[0] ?? '';
					delete state.catchup;
					await commit(restart);
				}
			} else failure = error;
			failed.add(lane);
			return;
		}
		const joined = lane === 'recent' && (!page.cursor || page.keys.includes(state.head!));
		if (!joined && page.cursor && seen[lane].has(page.cursor)) {
			failed.add(lane);
			failure = new Error('Repeated cursor');
			return;
		}
		if (joined) {
			state.head = state.catchup!.first;
			delete state.catchup;
		} else if (lane === 'recent') state.catchup!.cursor = page.cursor!;
		else {
			if (bulk && !bulk.last) state.bulk = state.bulk! + 1;
			else delete state.bulk;
			if (page.cursor) state.cursor = page.cursor;
			else delete state.cursor;
		}
		await commit(page, cursor, bulk?.source);
	}
	// Reserve one step per resumed walk even with a very small page budget.
	let remaining = Math.max(
		pageBudget - 1,
		resumed ? Number(!!state.cursor) + Number(!!state.catchup) : 0
	);
	while (remaining > 0) {
		const gap = !failed.has('recent') && state.catchup;
		const tail = !failed.has('history') && state.cursor;
		if (!gap && !tail) break;
		if (gap && remaining-- > 0) await advance('recent', gap.cursor);
		if (tail && remaining-- > 0) await advance('history', tail);
	}
	if (failure) throw failure;
	if (newer || state.catchup || state.cursor) return 'paused';
}

const expired = (error: unknown) =>
	error instanceof Error && 'status' in error && error.status === 400;
const deadline = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(30000)]);
async function hydrate(publicApi: Client, uris: Post['uri'][], signal: AbortSignal) {
	const posts: Post[] = [];
	for (let i = 0; i < uris.length; i += 25) {
		const result = await ok(
			publicApi.get('app.bsky.feed.getPosts', {
				signal: deadline(signal),
				params: { uris: uris.slice(i, i + 25) }
			})
		);
		const requested = new Set(uris.slice(i, i + 25));
		for (const post of result.posts)
			if (usable(post) && requested.delete(post.uri)) posts.push(post);
	}
	return posts;
}

// Keep the same page and request budget. Only overlap two public batches
// at a time; stop issuing work on the first failure and drain its sibling.
async function hydrateBulk(api: Client, uris: Post['uri'][], signal: AbortSignal) {
	const posts: Post[] = [];
	for (let i = 0; i < uris.length; i += 50) {
		signal.throwIfAborted();
		const batch = uris.slice(i, i + 50);
		const pair = await Promise.allSettled([
			hydrate(api, batch.slice(0, 25), signal),
			hydrate(api, batch.slice(25), signal)
		]);
		for (const result of pair) {
			if (result.status === 'rejected') throw result.reason;
			posts.push(...result.value);
		}
	}
	return posts;
}

export async function refreshBookmarks(
	ctx: Sync,
	provider: Provider,
	did: string,
	client: Client | null | undefined,
	permissions: PermissionSnapshot,
	online: boolean
) {
	if (!canRead(provider, did, permissions)) return 'connect';
	if (!online) return 'offline';
	if (!client) return 'unavailable';
	try {
		return await navigator.locks.request(
			`archive:${did}:${checkpointKey(provider)}`,
			{ signal: ctx.signal },
			() => syncBookmarks(ctx, provider, client)
		);
	} catch {
		ctx.signal.throwIfAborted();
		return 'unavailable';
	}
}
async function syncBookmarks(
	ctx: Sync,
	provider: Provider,
	client: Client
): Promise<'synced' | 'partial' | 'paused'> {
	const api = client.clone({ proxy: capability(provider).aud });
	const key = checkpointKey(provider);
	const { db, signal } = ctx;
	const [retry] = ctx.continuation
		? []
		: await db.retries(provider, 1, (await db.checkpoint(key)).retryAfter);
	let covered = false;
	async function read(cursor?: string) {
		if (retry && retry.cursor === cursor) covered = true;
		const page = await ok(
			api.get('app.bsky.bookmark.getBookmarks', {
				signal: deadline(ctx.signal),
				params: { limit: 100, cursor }
			})
		);
		const keys: string[] = [],
			posts: Post[] = [];
		const dates: BookmarkBatch['dates'] = new Map();
		for (const { item, subject, createdAt } of page.bookmarks) {
			const uri = subject.uri;
			if (
				!/^at:\/\/did:[^/?#]+\/app\.bsky\.feed\.post\/[\w.~-]+$/.test(uri) ||
				(createdAt !== undefined && !Number.isFinite(Date.parse(createdAt)))
			)
				throw Error('Invalid bookmark subject');
			keys.push(`${createdAt}:${uri}`);
			const previous = dates.get(uri);
			if (!previous || (createdAt && Date.parse(createdAt) > Date.parse(previous)))
				dates.set(uri, createdAt ?? null);
			if (
				item?.$type !== 'app.bsky.feed.defs#postView' ||
				item.uri !== uri ||
				!usable(item) ||
				uri.split('/')[2] !== item.author.did
			)
				continue;
			posts.push(item);
		}
		return { cursor: page.cursor, keys, posts, bookmarks: { provider, dates } };
	}
	const status = await collect(ctx, 'bookmarks', read, key);
	if (retry) {
		// Rotate even if a cursor expired or moved past the subject. Only a
		// valid snapshot from this service clears its durable omission marker.
		const state = await db.checkpoint(key);
		signal.throwIfAborted();
		await db.meta.put({ ...state, retryAfter: retry.uri });
		if (!covered && (await db.meta.get(retry.source))) {
			let page;
			try {
				page = await read(retry.cursor);
			} catch (error) {
				if (expired(error)) return status ?? 'partial';
				throw error;
			}
			await db.save('bookmarks', page.posts, signal, undefined, {
				bookmarks: page.bookmarks,
				pageCursor: retry.cursor
			});
			ctx.changed(page.posts);
		}
	}
	return status ?? ((await db.retries(provider, 1)).length ? 'partial' : 'synced');
}

export async function sync(
	ctx: Sync,
	source: Exclude<Source, 'bookmarks'>,
	did: Post['author']['did'],
	client: Client,
	publicApi = appView,
	postsChecked = false
) {
	const { signal, db, changed } = ctx;
	if (source !== 'replies') {
		return collect(ctx, source, async (cursor, state, bulk) => {
			const page = bulk
				? { records: bulk.records, cursor: bulk.last ? undefined : cursor }
				: await ok(
						client.get('com.atproto.repo.listRecords', {
							signal: deadline(signal),
							params: { repo: did, collection: collections[source], limit: 100, cursor }
						})
					);
			const keys = page.records.map((record) => record.uri);
			const boundary = state?.head ? keys.indexOf(state.head as Post['uri']) : -1;
			// Check every new activity and refresh a single overlapping batch, not
			// 100 already-seen subjects on every switch back to an unchanged feed.
			const records =
				boundary < 0
					? page.records
					: page.records.slice(0, Math.max(ctx.continuation ? 0 : 25, boundary));
			const dates = { ...state?.pendingDates };
			const subjects = records.flatMap((record) => {
				const subject = (record.value as { subject?: { uri?: string } })?.subject;
				const uri = source === 'posts' ? record.uri : subject?.uri;
				const createdAt = (record.value as { createdAt?: unknown })?.createdAt;
				const date =
					typeof createdAt === 'string' &&
					/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(createdAt)
						? Date.parse(createdAt)
						: NaN;
				if (source !== 'posts' && typeof uri === 'string' && Number.isFinite(date))
					dates[uri] = Math.max(dates[uri] ?? -Infinity, date);
				return typeof uri === 'string' &&
					/^at:\/\/did:[^/]+\/app\.bsky\.feed\.post\/[\w.~-]+$/.test(uri)
					? [uri as Post['uri']]
					: [];
			});
			// A successful response may omit an unavailable subject. Keep a rotating
			// retry list rather than silently advancing past a temporary omission.
			const pending = new Set(state?.pending);
			const uris = [
				...new Set([...subjects, ...(cursor || ctx.continuation ? [] : [...pending].slice(0, 25))])
			];
			const posts = bulk
				? await hydrateBulk(publicApi, uris, signal)
				: await hydrate(publicApi, uris, signal);
			for (const uri of uris) {
				pending.delete(uri);
				pending.add(uri);
			}
			for (const post of posts) pending.delete(post.uri);
			return { keys, posts, dates, pending: [...pending], cursor: page.cursor };
		});
	}
	// Direct replies to my own posts, not my outbound replies. Refresh parent counts
	// before skipping empty threads: a zero from last week isn't conclusive.
	changed([], 'Checking your posts');
	let checked = 0;
	if (!postsChecked)
		await sync(
			{
				...ctx,
				changed: (posts) => {
					checked += posts.length;
					changed([], `Checking your posts · ${checked.toLocaleString()}`);
				}
			},
			'posts',
			did,
			client,
			publicApi
		);
	const state = await db.checkpoint('replies');
	const budget = ctx.parentBudget ?? 25;
	const cutoff = Date.now() - 3_600_000;
	// Never reset an unfinished sweep on TTL expiry. Reserve space for both
	// the newest parents and unresolved ones without displacing history.
	const scanning = !state.finishedAt || state.finishedAt < cutoff;
	const share = Math.floor(budget / 4);
	// New posts behind a completed sweep are queued too. Drain additional
	// batches while making progress; never fast-loop on inaccessible threads.
	const retries =
		ctx.continuation && scanning
			? []
			: await db.retries('replies', scanning ? share : budget + 1, state.retryAfter);
	const moreRetries = retries.length > budget;
	if (moreRetries) retries.pop();
	const head = !ctx.continuation && state.cursor && share ? await db.parents(share) : [];
	const size = budget - retries.length - head.length;
	const history = scanning ? await db.parents(size + 1, state.cursor) : [];
	const more = history.length > size;
	if (more) history.pop();
	const retry = new Set(retries.map((r) => r.uri));
	const parents = [...new Set([...retry, ...head, ...history])];
	const previous = await db.threadMeta.bulkGet(parents);
	const queue = parents.filter(
		(uri, i) => retry.has(uri) || (previous[i]?.repliesFetchedAt ?? 0) < cutoff
	);
	const replies: Post[] = [];
	const unresolved = new Set(queue);
	let failure: unknown;
	for (let i = 0; i < queue.length; i += 25) {
		signal.throwIfAborted();
		const batch = queue.slice(i, i + 25);
		const stored = await db.posts.bulkGet(batch);
		const recent = stored
			.filter((p) => p && usable(p) && Date.now() - (p.publicFetchedAt ?? p.fetchedAt) < 60_000)
			.filter((p) => p !== undefined);
		const fresh = new Set(recent.map((p) => p.uri));
		const updated = await hydrate(
			publicApi,
			batch.filter((uri) => !fresh.has(uri)),
			signal
		).catch((error) => {
			signal.throwIfAborted();
			failure = error;
			return [];
		});
		if (updated.length) await db.save('posts', updated, signal);
		const active = [...recent, ...updated].filter((p) => {
			if (p.replyCount !== 0) return true;
			unresolved.delete(p.uri);
			return false;
		});
		for (let j = 0; j < active.length; j += 3) {
			await Promise.all(
				active.slice(j, j + 3).map(async (p) => {
					try {
						const { thread } = await ok(
							publicApi.get('app.bsky.feed.getPostThread', {
								signal: deadline(signal),
								params: { uri: p.uri, depth: 1, parentHeight: 0 }
							})
						);
						if (thread.$type !== 'app.bsky.feed.defs#threadViewPost' || thread.post?.uri !== p.uri)
							return;
						let complete = true;
						for (const reply of thread.replies ?? []) {
							if (reply.$type === 'app.bsky.feed.defs#threadViewPost' && usable(reply.post))
								replies.push(reply.post);
							else complete = false;
						}
						if (complete) unresolved.delete(p.uri);
					} catch (error) {
						signal.throwIfAborted();
						failure = error;
					}
				})
			);
		}
		changed([], `Checked ${i + batch.length} of ${queue.length} posts`);
	}
	if (scanning) {
		state.cursor = more ? history.at(-1) : undefined;
		state.finishedAt = more ? undefined : Date.now();
	}
	if (retries.length) state.retryAfter = retries.at(-1)?.uri;
	await db.save('replies', replies, signal, state, {
		threads: queue.filter((uri) => !unresolved.has(uri)),
		unresolved: [...unresolved]
	});
	changed(replies);
	if (failure) throw failure;
	if (more || (moreRetries && unresolved.size < retries.length)) return 'paused';
	if ((await db.retries('replies', 1)).length) return 'partial';
}
