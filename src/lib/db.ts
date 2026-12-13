import type { BulkPage } from './bootstrap';
import Dexie, { type EntityTable, type Table } from 'dexie';
import type { AppBskyFeedDefs } from '@atcute/bluesky';
import {
	providers,
	type BookmarkBatch,
	type Origins,
	type Provider,
	type checkpointKey
} from './bookmarks';

export const sources = ['likes', 'bookmarks', 'posts', 'reposts', 'replies'] as const;
export type Source = (typeof sources)[number];
export type Post = AppBskyFeedDefs.PostView;
// v2 stored unavailable bookmark variants inline alongside real post views.
export function usable(post: Post) {
	if (
		!post ||
		(post.$type && post.$type !== 'app.bsky.feed.defs#postView') ||
		typeof post.uri !== 'string' ||
		typeof post.author?.did !== 'string' ||
		typeof post.author.handle !== 'string' ||
		(post.author.displayName != null && typeof post.author.displayName !== 'string') ||
		!post.record ||
		typeof post.record !== 'object'
	)
		return false;
	const embed = post.embed;
	const media = embed?.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed;
	if (media?.$type === 'app.bsky.embed.images#view') return Array.isArray(media.images);
	if (media?.$type === 'app.bsky.embed.gallery#view') return Array.isArray(media.items);
	return true;
}
export type Activity = Partial<Record<'likes' | 'reposts', number>>;
export type StoredPost = Post & {
	activity?: Activity;
	sources: Source[];
	savedAt: number;
	fetchedAt: number;
	publicFetchedAt?: number;
};
export type SearchPost = Post & {
	bookmarkOrigins?: Origins;
	matches?: Source[];
	interaction?: number;
};
type CheckpointKey = Source | ReturnType<typeof checkpointKey>;
export interface Checkpoint {
	source: CheckpointKey;
	cursor?: string;
	head?: string;
	bulk?: number;
	// A separate walk from a newer first record down to head, never the older tail.
	catchup?: { first: string; cursor: string };
	retryAfter?: string;
	// Replies use cursor as an exclusive authored URI, independent of freshness.
	finishedAt?: number;
	// Public subjects omitted by getPosts. Never populated for private bookmarks.
	pending?: Post['uri'][];
	pendingDates?: Record<string, number>;
}
// Stored separately so public hydration and search never need provider data.
const originKey = (uri: string) => `bookmark:${uri}` as const;
type BookmarkMeta = { source: ReturnType<typeof originKey>; origins: Origins; view?: Provider };
type Queue = Provider | 'replies';
const retryKey = (queue: Queue, uri: string) => `retry:${queue}:${uri}` as const;
type Retry = { source: ReturnType<typeof retryKey>; uri: Post['uri']; cursor?: string };
export type Schedule = {
	source: `sync:${CheckpointKey}`;
	status: 'synced' | 'paused' | 'partial' | 'unavailable';
	due: number;
	delay: number;
	positions?: string[];
	refreshed: number;
};
type Meta =
	| Checkpoint
	| BookmarkMeta
	| Retry
	| Schedule
	| BulkPage
	| { source: '$bootstrap' }
	| { source: '$updates'; firstStamp: number; stamp: number };
function provenance(
	previous: Meta | undefined,
	post: StoredPost | undefined
): Pick<BookmarkMeta, 'origins' | 'view'> {
	if (previous && 'origins' in previous) return previous;
	// Existing v2 history only knew Bluesky, and never stored the bookmark date.
	return post?.sources.includes('bookmarks')
		? { origins: { bluesky: null }, view: 'bluesky' }
		: { origins: {} };
}
export class Archive extends Dexie {
	posts!: EntityTable<StoredPost, 'uri'>;
	meta!: Table<Meta, Meta['source']>;
	async revision() {
		const entry = await this.meta.get('$updates');
		return entry?.source === '$updates' ? entry : undefined;
	}
	async checkpoint(source: CheckpointKey): Promise<Checkpoint> {
		const entry = await this.meta.get(source);
		return entry?.source === source ? entry : { source };
	}
	threadMeta!: EntityTable<{ uri: string; repliesFetchedAt: number }, 'uri'>;
	constructor(did: string) {
		super(`atmo-${did}`);
		// Retain the original per-DID schema; never enumerate or delete unrelated databases.
		const posts = 'uri, *sources, savedAt, fetchedAt, likeCount, repostCount, replyCount';
		this.version(1).stores({ posts, meta: 'source' });
		this.version(2).stores({ posts, meta: 'source', threadMeta: 'uri' });
	}
	// Rotate unresolved records by key. Read only the requested slice, not the queue.
	async retries(queue: Queue, limit: number, after = '') {
		const end = retryKey(queue, '\uffff');
		const read = (start: string) =>
			this.meta
				.where('source')
				.between(retryKey(queue, start), end, false)
				.limit(limit)
				.toArray() as Promise<Retry[]>;
		const rows = await read(after);
		return rows.length || !after ? rows : read('');
	}
	// The v2 multi-entry index orders equal source keys by URI. Native seek avoids
	// walking every previously checked parent or adding a new index to old archives.
	async parents(limit: number, after?: string) {
		await this.open();
		return new Promise<Post['uri'][]>((resolve, reject) => {
			const tx = this.backendDB().transaction('posts');
			const request = tx.objectStore('posts').index('sources').openKeyCursor('posts', 'prev');
			const keys: Post['uri'][] = [];
			tx.onabort = () => reject(tx.error);
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor) return resolve(keys);
				const uri = cursor.primaryKey as Post['uri'];
				if (after && uri > after) return cursor.continuePrimaryKey('posts', after);
				if (uri !== after) keys.push(uri);
				if (keys.length >= limit) resolve(keys);
				else cursor.continue();
			};
		});
	}
	async bookmarkIndex() {
		// One native key-range read instead of one request per overlapping URI.
		const rows = await this.meta.where('source').startsWith('bookmark:').limit(100_001).toArray();
		if (rows.length > 100_000) return;
		const map = new Map<string, Origins>();
		for (const row of rows)
			if ('origins' in row) map.set(row.source.slice('bookmark:'.length), row.origins);
		return map;
	}
	async origins(uris: Post['uri'][]) {
		return (await this.meta.bulkGet(uris.map(originKey))).map((m) =>
			m && 'origins' in m ? m.origins : { bluesky: null }
		);
	}
	async page(source: Source | 'public' | 'all', uris: Post['uri'][]): Promise<SearchPost[]> {
		const rows = await this.posts.bulkGet(uris);
		const meta = source === 'bookmarks' ? await this.meta.bulkGet(uris.map(originKey)) : undefined;
		return rows.flatMap((row, i) => {
			if (
				!row ||
				!usable(row) ||
				!(
					source === 'all' ||
					(source === 'public'
						? row.sources.some((s) => s !== 'bookmarks')
						: row.sources.includes(source))
				)
			)
				return [];
			const origins = meta ? provenance(meta[i], row).origins : undefined;
			// Project only this page's post views, not archive membership or viewer state.
			const post: SearchPost & Partial<StoredPost> = row;
			delete post.sources;
			delete post.activity;
			delete post.matches;
			delete post.interaction;
			delete post.savedAt;
			delete post.fetchedAt;
			delete post.publicFetchedAt;
			delete post.viewer;
			delete post.bookmarkOrigins;
			if (origins) post.bookmarkOrigins = origins;
			return [post];
		});
	}
	async save(
		source: Source,
		posts: Post[],
		signal: AbortSignal,
		checkpoint?: Checkpoint,
		extra: {
			threads?: Post['uri'][];
			unresolved?: Post['uri'][];
			bookmarks?: BookmarkBatch;
			pageCursor?: string;
			consumed?: BulkPage['source'];
			dates?: Record<string, number>;
		} = {}
	) {
		const unique = new Map(posts.filter(usable).map((p) => [p.uri, p]));
		const batch =
			source === 'bookmarks'
				? (extra.bookmarks ?? {
						provider: 'bluesky',
						dates: new Map(posts.map((p) => [p.uri, null]))
					})
				: undefined;
		const keys = [...new Set([...unique.keys(), ...(batch?.dates.keys() ?? [])])];
		await this.transaction('rw', this.posts, this.meta, this.threadMeta, async () => {
			const existing = await this.posts.bulkGet(keys);
			const metadata = batch ? await this.meta.bulkGet(keys.map(originKey)) : [];
			signal.throwIfAborted();
			// A monotonic high-water mark lets other tabs catch up via the existing
			// fetchedAt index. Advancing it in this transaction prevents skipped writes.
			const previous = await this.revision();
			const now = Math.max(Date.now(), (previous?.stamp ?? 0) + 1);
			const changes: StoredPost[] = [],
				origins: BookmarkMeta[] = [],
				retries: Retry[] = [],
				resolved = (extra.threads ?? []).map((uri) => retryKey('replies', uri));
			for (const uri of extra.unresolved ?? [])
				retries.push({ source: retryKey('replies', uri), uri });
			// Backfills or new posts can land behind an in-progress reply sweep.
			const sweep = source === 'posts' ? await this.checkpoint('replies') : undefined;
			for (const [i, uri] of keys.entries()) {
				const old = existing[i];
				let post = unique.get(uri);
				if (batch) {
					const info = provenance(metadata[i], old);
					const { provider, dates } = batch;
					const retry = retryKey(provider, uri);
					if (post) resolved.push(retry);
					else retries.push({ source: retry, uri, cursor: extra.pageCursor });
					const date = dates.get(uri),
						before = info.origins[provider];
					if (!before || (date && Date.parse(date) > Date.parse(before)))
						info.origins[provider] = date ?? null;
					// A bookmark from a second provider must never replace a public view
					// or make search order depend on which network request finished first.
					if (post) {
						if (
							old &&
							usable(old) &&
							(old.sources.some((s) => s !== 'bookmarks') ||
								(info.view && providers.indexOf(info.view) < providers.indexOf(provider)))
						)
							post = old;
						else info.view = provider;
					}
					origins.push({ source: originKey(uri), origins: info.origins, view: info.view });
					// Remember an unavailable subject privately but never turn an unrelated
					// public record into a bookmark or send it to a public hydration endpoint.
					if (!post && old?.sources.includes('bookmarks') && usable(old)) post = old;
				}
				if (!post) continue;
				if (
					sweep &&
					!old?.sources.includes('posts') &&
					(sweep.finishedAt || (sweep.cursor && uri >= sweep.cursor))
				)
					retries.push({ source: retryKey('replies', uri), uri });
				const next: StoredPost = {
					...post,
					sources: [...new Set([...(old?.sources ?? []), source])],
					savedAt: old?.savedAt ?? now,
					fetchedAt: now
				};
				const date = extra.dates?.[uri] ?? NaN;
				delete next.activity;
				if (old?.activity) next.activity = old.activity;
				if ((source === 'likes' || source === 'reposts') && Number.isFinite(date))
					next.activity = {
						...old?.activity,
						[source]: Math.max(old?.activity?.[source] ?? -Infinity, date)
					};
				if (batch && old?.sources.includes('posts'))
					next.publicFetchedAt = old.publicFetchedAt ?? old.fetchedAt;
				else delete next.publicFetchedAt;
				changes.push(next);
			}
			if (resolved.length) await this.meta.bulkDelete(resolved);
			if (retries.length) await this.meta.bulkPut(retries);
			if (origins.length) await this.meta.bulkPut(origins);
			if (changes.length) {
				await this.meta.put({
					source: '$updates',
					stamp: now,
					firstStamp: previous?.firstStamp ?? now
				});
				await this.posts.bulkPut(changes);
			}
			if (extra.consumed) await this.meta.delete(extra.consumed);
			if (checkpoint) await this.meta.put(checkpoint);
			if (extra.threads?.length)
				await this.threadMeta.bulkPut(extra.threads.map((uri) => ({ uri, repliesFetchedAt: now })));
			signal.throwIfAborted();
		});
	}
}
