import { liveQuery } from 'dexie';
import { Archive, usable, type Post, type SearchPost, type StoredPost } from './db';
import { Collection, type Group } from './collection';
import { publicSources, scope } from './scope';
import { indexPost, parse, type Entry, type Order } from './query';
import { cover } from './moderation';
import { Similarity, terms, type Encode } from './similarity';

type View = 'public' | 'all';
export type Open = { did: string; source: View; archive: string; port: MessagePort };
export type Request =
	| { type: 'model'; enabled: boolean; download: boolean; id: number }
	| { type: 'suggest'; id: number; q: string | null; field: Group; context?: string }
	| { type: 'following'; dids: string[] }
	| {
			type: 'search';
			id: number;
			q: string;
			order: Order;
			limit: number;
			displayedId?: number;
			seed?: string;
	  };
export type Response =
	| { type: 'model'; id: number; ready: boolean }
	| { type: 'suggestions'; id: number; handles: string[] }
	| { type: 'ready' }
	| { type: 'indexed'; stamp: number }
	| { type: 'invalidated'; id: number }
	| { type: 'error' }
	| {
			type: 'results';
			id: number;
			posts: SearchPost[];
			canTry?: boolean;
			eligible?: string[];
			stamp: number;
			privateView: boolean;
			incomplete: boolean;
			total: number;
			count: number;
			offset: number;
	  };

// Keep compact documents, not hydrated posts, across switches in this worker.
// Only two complete collections survive, and only while the DB stamp agrees.
let previous: (() => void) | undefined;
let owner = '';
let version = 0;
const pool = new Map<string, Entry>();
const capacity = 100_000;
const recent = new Map<View, Collection>();
// Only the public weights survive a port change. No account data in this promise.
let model: { controller: AbortController; ready: Promise<Encode> } | undefined;

onmessage = ({ data: { did, source, archive, port } }: MessageEvent<Open>) => {
	previous?.();
	if (owner !== archive) {
		pool.clear();
		recent.clear();
		owner = archive;
		version = 0;
	}
	const db = new Archive(archive);
	let collection = new Collection(did);
	let stopped = false;
	let similarity: Similarity | undefined;
	let modelId = 0;
	let ranked: { candidates: Entry[]; seed: string; q: string; hits: Entry[] } | undefined;
	let unsubscribe: (() => void) | undefined;
	let query: Extract<Request, { type: 'search' }> | undefined;
	let timer: ReturnType<typeof setTimeout>;
	let runId = 0;
	let delivered = -1;
	let following: ReadonlySet<string> | undefined;
	let lastPage: { hits: Entry[]; limit: number; q: string; id: number } | undefined;
	let originsByUri: Awaited<ReturnType<Archive['bookmarkIndex']>>;
	const skipped = new Map<string, Pick<Entry, 'sources' | 'origins'>>();
	let suggestion: Extract<Request, { type: 'suggest' }> | undefined;
	function suggest() {
		if (!suggestion || suggestion.q === null) return;
		const context = suggestion.context ?? query?.q ?? '';
		// An unapplied draft cannot open a different privacy projection.
		const matches = scope(parse(context).filters).private === (source === 'all');
		send({
			type: 'suggestions',
			id: suggestion.id,
			handles: matches ? collection.suggest(suggestion.field, suggestion.q, context) : []
		});
	}
	previous = () => {
		stopped = true;
		clearTimeout(timer);
		unsubscribe?.();
		port.close();
		db.close();
	};
	const send = (response: Response) => {
		if (!stopped) port.postMessage(response);
	};
	const fail = () => send({ type: 'error' });
	function remember(entry: Entry) {
		if (pool.size >= capacity && !pool.has(entry.uri)) pool.clear();
		pool.set(entry.uri, entry);
	}
	function setModel({ enabled, download, id }: Extract<Request, { type: 'model' }>) {
		modelId = id;
		similarity = ranked = undefined;
		if (!enabled) {
			model?.controller.abort();
			model = undefined;
			return;
		}
		if (!model) {
			const controller = new AbortController();
			const ready = import('./potion').then((m) =>
				m.loadPotion(download, AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]))
			);
			model = { controller, ready };
		}
		void model.ready
			.then((encode) => {
				if (stopped || id !== modelId) return;
				similarity = new Similarity(encode);
				send({ type: 'model', id, ready: true });
				schedule();
			})
			.catch(() => {
				if (stopped || id !== modelId) return;
				model = undefined;
				send({ type: 'model', id, ready: false });
			});
	}
	async function run() {
		if (!query || stopped) return;
		const { id, q, order, limit, seed } = query;
		const current = ++runId;
		const stamp = version;
		const engine = similarity;
		const semantic = seed !== undefined;
		const candidates = collection.find(
			semantic ? terms(q).constraints : q,
			semantic ? 'Newest' : order,
			following
		);
		let hits = candidates;
		if (!semantic) ranked = undefined;
		else {
			if (!engine) return;
			if (ranked?.candidates === candidates && ranked.seed === seed && ranked.q === q)
				hits = ranked.hits;
			else {
				const cancelled = () =>
					stopped ||
					current !== runId ||
					id !== query?.id ||
					engine !== similarity ||
					stamp !== version;
				const sorted = await engine.rank(candidates, seed, q, cancelled);
				if (!sorted || cancelled()) return;
				hits = sorted;
				ranked = { candidates, seed, q, hits };
			}
		}
		const parsed = parse(q);
		const selection = scope(parsed.filters);
		const count = collection.count;
		const offset =
			lastPage?.hits === hits &&
			lastPage.id === query.displayedId &&
			lastPage.q === q &&
			lastPage.limit < limit
				? lastPage.limit
				: 0;
		const window = hits.slice(offset, limit);
		const posts = await db.page(
			source,
			window.map((hit) => hit.uri)
		);
		// A commit can race both the scan and hydration. A newer revision will
		// schedule another run; never pair an old score with a new snapshot.
		if (semantic && ((await db.revision())?.stamp ?? 0) !== stamp) return;
		for (const [i, post] of posts.entries()) {
			const hit = window[i];
			if (post.uri !== hit.uri) return;
			post.matches = selection.matches(hit);
			if (source === 'all' && post.matches.includes('bookmarks'))
				post.bookmarkOrigins = selection.providers.length
					? Object.fromEntries(
							selection.providers
								.filter((p) => hit.origins?.[p] !== undefined)
								.map((p) => [p, hit.origins?.[p]])
						)
					: hit.origins;
			if (
				order === 'Latest interaction' ||
				parsed.filters.some((f) => f.field === 'acted' || f.field === 'before')
			)
				post.interaction = selection.interaction(hit);
		}
		if (stopped || current !== runId || id !== query.id || (semantic && engine !== similarity))
			return;
		if (semantic && (posts.length !== window.length || posts.some((post) => cover(post, true))))
			return;
		delivered = id;
		lastPage = { hits, limit, q, id };
		send({
			type: 'results',
			id,
			posts,
			canTry: !!engine && !semantic && !hits.length && !!engine.vector(terms(q).text),
			eligible: engine
				? window.filter((hit) => engine.vector(hit.body)).map((hit) => hit.uri)
				: undefined,
			stamp,
			privateView: source === 'all',
			incomplete: skipped.size > 0 && [...skipped.values()].some(selection.accepts),
			total: hits.length,
			count,
			offset
		});
	}
	function schedule(delay = 0) {
		clearTimeout(timer);
		timer = setTimeout(() => void run().catch(fail), delay);
	}
	port.onmessage = ({ data }: MessageEvent<Request>) => {
		if (stopped) return;
		if (data.type === 'model') {
			setModel(data);
		} else if (data.type === 'following') {
			following = new Set(data.dids);
		} else if (data.type === 'suggest') {
			suggestion = data;
			suggest();
		} else {
			// Debounce only while earlier input is still in flight, not after a rendered search.
			const burst = query && delivered !== query.id && data.q !== query.q;
			query = data;
			schedule(burst ? 16 : 0);
		}
	};
	async function insert(rows: (StoredPost | undefined)[], update = false) {
		const bookmarks =
			source === 'all'
				? rows.flatMap((row) =>
						row &&
						Array.isArray(row.sources) &&
						row.sources.includes('bookmarks') &&
						!originsByUri?.has(row.uri)
							? [row.uri]
							: []
					)
				: [];
		// A provider can commit between the origin snapshot and the membership
		// read. Confirm misses before assigning the legacy Bluesky fallback.
		const origins = bookmarks.length ? await db.origins(bookmarks) : [];
		if (stopped) return false;
		let i = 0,
			changed = false;
		for (const row of rows) {
			if (!row || !Array.isArray(row.sources)) continue;
			if (update) pool.delete(row.uri);
			const memberships =
				source === 'public' ? row.sources.filter((s) => s !== 'bookmarks') : row.sources;
			if (!memberships.length) continue;
			const cached = !update && pool.get(row.uri);
			const origin =
				source === 'all' && memberships.includes('bookmarks')
					? (originsByUri?.get(row.uri) ?? origins[i++])
					: undefined;
			let entry: Entry | undefined;
			try {
				if (usable(row)) {
					entry = cached ? { ...cached, origins: origin } : indexPost(row, origin);
					const text = (row.record as { text?: unknown })?.text;
					if (!cached && typeof text === 'string' && !cover(row, true)) entry.body = text;
				}
			} catch {
				// Isolate malformed nested data in legacy snapshots as well.
			}
			if (!entry) {
				const stale = collection.rows.get(row.uri);
				if (stale) delete stale.body;
				skipped.set(row.uri, { sources: memberships, origins: origin });
				changed = true;
				continue;
			}
			skipped.delete(row.uri);
			entry.sources = memberships;
			remember(entry);
			collection.put(entry);
			changed = true;
		}
		return changed;
	}
	async function load() {
		const size = 768;
		// Project a warm union without rereading or reindexing all the public
		// posts. Only the private view needs the additional bookmark records.
		const other = recent.get(source === 'all' ? 'public' : 'all');
		if (source === 'all') originsByUri = await db.bookmarkIndex();
		if (stopped) return;
		if (other) {
			for (const entry of other.rows.values()) {
				if (source === 'all' || !entry.sources?.includes('bookmarks')) collection.put(entry);
				else {
					const sources = entry.sources.filter((s) => s !== 'bookmarks');
					if (sources.length) collection.put({ ...entry, sources, origins: undefined });
				}
			}
			if (source === 'all') {
				const keys = await db.posts.where('sources').equals('bookmarks').primaryKeys();
				if (stopped) return;
				const missing = keys.filter((uri) => {
					const entry = collection.rows.get(uri);
					if (!entry || !originsByUri?.has(uri)) return true;
					collection.put({
						...entry,
						sources: [...(entry.sources ?? []), 'bookmarks'],
						origins: originsByUri.get(uri)
					});
					return false;
				});
				for (let i = 0; !stopped && i < missing.length; i += size)
					await insert(await db.posts.bulkGet(missing.slice(i, i + size)));
			}
			return;
		}
		const sourceRows = () =>
			source === 'all' ? db.posts.toCollection() : db.posts.where('sources').equals('likes');
		// Do not wait for the full keys request before making the first posts usable.
		const first = await sourceRows().limit(128).toArray();
		if (stopped) return;
		await insert(first);
		if (first.length < 128 && source !== 'public') return;
		await run();
		const [total, count] = await Promise.all([db.posts.count(), sourceRows().count()]);
		if (stopped) return;
		let lastPartial = performance.now();
		async function batch(posts: (StoredPost | undefined)[]) {
			await insert(posts.filter((p) => !!p && !collection.rows.has(p.uri)));
			if (performance.now() - lastPartial > 300) {
				lastPartial = performance.now();
				schedule();
			}
		}
		// Native getAll in primary-key ranges avoids a cursor round trip per post
		// and avoids allocating every hydrated record in the collection at once.
		// Never prefetch a private-only post while opening a public collection.
		if (count === total) {
			let after: Post['uri'] | undefined;
			while (!stopped) {
				const page: StoredPost[] = await (
					after ? db.posts.where('uri').above(after) : db.posts.toCollection()
				)
					.limit(size)
					.toArray();
				if (stopped) return;
				await batch(page);
				if (page.length < size) break;
				after = page.at(-1)!.uri;
			}
		} else {
			// A sparse source or one already in memory only needs its membership keys.
			const missing =
				source === 'public'
					? [
							...new Set(
								(
									await Promise.all(
										publicSources.map((s) => db.posts.where('sources').equals(s).primaryKeys())
									)
								).flat()
							)
						]
					: await sourceRows().primaryKeys();
			if (stopped) return;
			for (let i = 0; i < missing.length; i += size) {
				const posts = await db.posts.bulkGet(missing.slice(i, i + size));
				if (stopped) return;
				await batch(posts);
			}
		}
	}
	async function open() {
		const stamp = (await db.revision())?.stamp ?? 0;
		if (stopped) return;
		if (version !== stamp) {
			pool.clear();
			recent.clear();
			version = stamp;
		}
		const cached = recent.get(source);
		if (cached) collection = cached;
		else await load();
		if (stopped) return;
		recent.delete(source);
		if (recent.size >= 2) recent.delete(recent.keys().next().value!);
		if (!skipped.size && collection.reusable(capacity)) recent.set(source, collection);
		// Observe a single cheap revision key, including writes from other tabs.
		// Consume the committed deltas in order even if notifications coalesce.
		let tail = Promise.resolve();
		const sub = liveQuery(() => db.revision()).subscribe({
			next: (revision) => {
				if (!revision) return;
				tail = tail
					.then(async () => {
						if (stopped || version >= revision.stamp) return;
						const changes = await db.posts
							.where('fetchedAt')
							.between(version ? version + 1 : revision.firstStamp, revision.stamp, true, true)
							.toArray();
						if (stopped) return;
						for (const key of recent.keys()) if (key !== source) recent.delete(key);
						if (query?.seed !== undefined && changes.some((row) => collection.rows.has(row.uri))) {
							send({ type: 'invalidated', id: query.id });
							ranked = lastPage = undefined;
						}
						const changed = await insert(changes, true);
						if (stopped) return;
						version = revision.stamp;
						for (const [key, index] of recent)
							if (skipped.size || !index.reusable(capacity)) recent.delete(key);
						if (changed || query?.seed !== undefined) {
							schedule();
							suggest();
						} else send({ type: 'indexed', stamp: version });
					})
					.catch(fail);
			},
			error: fail
		});
		unsubscribe = () => sub.unsubscribe();
		originsByUri = undefined;
		await run();
		send({ type: 'ready' });
		suggest();
	}
	void open().catch(fail);
};
