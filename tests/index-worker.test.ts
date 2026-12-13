import 'fake-indexeddb/auto';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { Archive, type StoredPost, type Post } from '../src/lib/db';
import { demoDid, fixture } from '../src/lib/fixtures';
import type { Open, Request, Response } from '../src/lib/index.worker';

type Results = Extract<Response, { type: 'results' }>;
let open: (event: { data: Open }) => void;
beforeAll(async () => {
	vi.stubGlobal('onmessage', null);
	await import('../src/lib/index.worker');
	open = globalThis.onmessage as unknown as typeof open;
	vi.unstubAllGlobals();
});
afterEach(() => vi.restoreAllMocks());
const signal = new AbortController().signal;
function view(archive: string, source: Open['source']) {
	const { port1, port2 } = new MessageChannel();
	const messages: Response[] = [];
	open({ data: { did: demoDid, archive, source, port: port2 } });
	let id = 0;
	async function search(q: string, limit = 25, displayedId?: number) {
		const request: Request = { type: 'search', id: ++id, q, order: 'Newest', limit, displayedId };
		return new Promise<Results>((resolve, reject) => {
			port1.onmessage = ({ data }: MessageEvent<Response>) => {
				messages.push(data);
				if (data.type === 'error') reject(Error('Local index failed'));
				// Request a final page after the open even if the first response was partial.
				if (data.type === 'ready') port1.postMessage({ ...request, id: ++id });
				if (data.type === 'results' && data.id === id && messages.some((m) => m.type === 'ready'))
					resolve(data);
			};
			port1.postMessage(request);
		});
	}
	return { search, messages, close: () => port1.close() };
}

it('skips stored v2 placeholders per projection, preserves their bytes and repairs only with a valid snapshot', async () => {
	const archive = crypto.randomUUID();
	const db = new Archive(archive);
	const rows = Array.from(
		{ length: 55 },
		(_, i) => ({ ...fixture(1), uri: `${fixture(1).uri}valid${i}` }) as Post
	);
	await db.save('likes', rows, signal);
	await db.save('bookmarks', rows, signal);
	const legacy = [
		{
			uri: fixture(2).uri,
			$type: 'app.bsky.feed.defs#blockedPost',
			blocked: true,
			sources: ['bookmarks']
		},
		{
			uri: fixture(3).uri,
			$type: 'app.bsky.feed.defs#notFoundPost',
			sources: ['bookmarks', 'likes']
		},
		{
			...fixture(4),
			embed: { $type: 'app.bsky.embed.images#view', images: null },
			sources: ['bookmarks']
		}
	].map((row) => ({ ...row, savedAt: 5, fetchedAt: 9 })) as unknown as StoredPost[];
	await db.posts.bulkPut(legacy);
	const publicView = view(archive, 'public');
	expect(await publicView.search('in:reposts')).toMatchObject({ total: 0, incomplete: false });
	expect(await publicView.search('in:likes')).toMatchObject({ total: 55, incomplete: true });
	expect(JSON.stringify(publicView.messages)).not.toMatch(
		/bookmarks|bluesky|blockedPost|notFoundPost/
	);
	publicView.close();
	const privateView = view(archive, 'all');
	const first = await privateView.search('in:bookmarks');
	expect(first).toMatchObject({ total: 55, incomplete: true });
	const rest = await privateView.search('in:bookmarks', 55, first.id);
	expect(rest).toMatchObject({ offset: 25, total: 55, incomplete: true });
	expect([...first.posts, ...rest.posts].map((p) => p.uri).sort()).toEqual(
		rows.map((p) => p.uri).sort()
	);
	expect(await db.posts.bulkGet(legacy.map((p) => p.uri))).toEqual(legacy);
	privateView.close();
	await db.save('bookmarks', [fixture(2), fixture(3), fixture(4)], signal, undefined, {
		bookmarks: { provider: 'eurosky', dates: new Map(legacy.map((p) => [p.uri, null])) }
	});
	expect(await db.posts.get(fixture(3).uri)).toMatchObject({
		savedAt: 5,
		sources: ['bookmarks', 'likes'],
		author: fixture(3).author
	});
	expect(await db.posts.get(fixture(2).uri)).toMatchObject({
		savedAt: 5,
		sources: ['bookmarks'],
		author: fixture(2).author
	});
	const repaired = view(archive, 'public');
	expect(await repaired.search('')).toMatchObject({ total: 56, incomplete: false });
	repaired.close();
	const repairedPrivate = view(archive, 'all');
	expect(await repairedPrivate.search('in:bookmarks')).toMatchObject({
		total: 58,
		incomplete: false
	});
	repairedPrivate.close();
	db.close();
});

for (const warm of [false, true])
	it(`never reports a legacy Bluesky origin for a concurrent Eurosky commit (warm public projection: ${warm})`, async () => {
		const archive = crypto.randomUUID();
		const db = new Archive(archive);
		const post = fixture(2);
		await db.save('likes', [post], signal);
		if (warm) {
			const initial = view(archive, 'public');
			await initial.search('');
			initial.close();
		}
		const snapshot = Archive.prototype.bookmarkIndex;
		vi.spyOn(Archive.prototype, 'bookmarkIndex').mockImplementationOnce(async function (
			this: Archive
		) {
			const before = await snapshot.call(this);
			await db.save('bookmarks', [post], signal, undefined, {
				bookmarks: { provider: 'eurosky', dates: new Map([[post.uri, null]]) }
			});
			return before;
		});
		const current = view(archive, 'all');
		expect(await current.search('provider:bluesky')).toMatchObject({ total: 0 });
		const responses = current.messages.filter((m) => m.type === 'results');
		expect(responses.length).toBeGreaterThan(0);
		for (const result of responses) expect(result).toMatchObject({ total: 0, posts: [] });
		expect(await current.search('provider:eurosky')).toMatchObject({
			total: 1,
			posts: [{ bookmarkOrigins: { eurosky: null } }]
		});
		current.close();
		db.close();
	});
