import 'fake-indexeddb/auto';
import { Client } from '@atcute/client';
import { afterEach, expect, it, vi } from 'vitest';
import { declaredScopes } from '../src/lib/bookmarks';
import { Archive, type Post } from '../src/lib/db';
import { demoDid, fixture } from '../src/lib/fixtures';
import { refreshBookmarks, sync } from '../src/lib/sync';

const grants = { did: demoDid, requestedScope: declaredScopes, grantedScope: declaredScopes };
function context() {
	vi.stubGlobal('navigator', {
		locks: { request: (_key: string, _opts: unknown, run: () => unknown) => run() }
	});
	return {
		db: new Archive(crypto.randomUUID()),
		changed: vi.fn(),
		signal: new AbortController().signal,
		pageBudget: 5,
		parentBudget: 100
	};
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
const post = (n: number): Post => ({
	...fixture(3),
	uri: `${fixture(3).uri}${String(n).padStart(5, '0')}`
});
const date = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const query = (path: string) => new URL(path, 'https://local.test').searchParams;

for (const source of ['likes', 'bookmarks'] as const) {
	it(`${source}: closes moving gaps across budgets independently of failed and expired history`, async () => {
		const ctx = context();
		let newest = 1300;
		let fail = 0;
		const calls: number[] = [];
		const client = new Client({
			handler: async (path) => {
				const top = Number(query(path).get('cursor') ?? newest);
				calls.push(top);
				if (fail && top === 800) return Response.json({ error: 'InvalidCursor' }, { status: fail });
				const ids = Array.from({ length: Math.min(top, 100) }, (_, i) => top - i);
				const cursor = top > 100 ? String(top - 100) : undefined;
				return Response.json(
					source === 'likes'
						? {
								cursor,
								records: ids.map((n) => ({
									uri: `record-${n}`,
									value: { subject: { uri: post(n).uri }, createdAt: date(n) }
								}))
							}
						: {
								cursor,
								bookmarks: ids.map((n) => ({
									subject: { uri: post(n).uri },
									item: post(n),
									createdAt: date(n)
								}))
							}
				);
			}
		});
		const api = new Client({
			handler: async (path) =>
				Response.json({
					posts: query(path)
						.getAll('uris')
						.map((uri) => ({ ...fixture(3), uri }))
				})
		});
		const key = source === 'likes' ? source : 'bookmarks:eurosky';
		async function pass() {
			calls.length = 0;
			if (source === 'bookmarks')
				return refreshBookmarks(ctx, 'eurosky', demoDid, client, grants, true);
			return sync(ctx, 'likes', demoDid, client, api).then(
				(status) => status ?? 'synced',
				() => 'unavailable'
			);
		}
		expect(await pass()).toBe('paused');
		expect(calls).toEqual([1300, 1200, 1100, 1000, 900]);
		newest += 650;
		fail = 503;
		expect(await pass()).toBe('unavailable');
		expect(calls).toEqual([1950, 1850, 800, 1750, 1650]);
		expect(await ctx.db.posts.get(post(newest).uri)).toBeDefined();
		expect(await ctx.db.checkpoint(key)).toMatchObject({
			cursor: '800',
			catchup: { cursor: '1550' }
		});
		// Another gap opens before the first one has joined. No boundary may skip it.
		newest += 205;
		expect(await pass()).toBe('unavailable');
		expect(calls[0]).toBe(newest);
		expect((await ctx.db.checkpoint(key)).head).toContain('1950');
		fail = 0;
		expect(await pass()).toBe('paused');
		expect(calls).toEqual([2155, 2055, 800, 1955, 700]);
		newest++;
		expect(await pass()).toBe('paused');
		expect(await ctx.db.posts.get(post(newest).uri)).toBeDefined();
		expect(await pass()).toBe('synced');
		expect(await ctx.db.posts.toCollection().primaryKeys()).toEqual(
			Array.from({ length: newest }, (_, i) => post(i + 1).uri)
		);
		// Expire a genuinely resumed tail; require a bounded full first page and recovery.
		await ctx.db.meta.put({ ...(await ctx.db.checkpoint(key)), cursor: '800' });
		fail = 400;
		newest++;
		expect(await pass()).toBe('paused');
		expect(calls).toEqual([newest, 800, newest]);
		fail = 0;
		for (let i = 0; i < 7; i++) {
			const status = await pass();
			expect(calls.length).toBeLessThanOrEqual(5);
			if (status === 'synced') break;
			expect(status).toBe('paused');
		}
		expect((await ctx.db.checkpoint(key)).cursor).toBeUndefined();
		const rows = await ctx.db.posts.toArray();
		expect(rows.map((p) => p.uri)).toEqual(
			Array.from({ length: newest }, (_, i) => post(i + 1).uri)
		);
		const dates =
			source === 'likes'
				? rows.map((p) => p.activity?.likes)
				: (await ctx.db.origins(rows.map((p) => p.uri))).map((o) => Date.parse(o.eurosky!));
		expect(dates).toEqual(rows.map((_, i) => Date.parse(date(i + 1))));
	});
}

it('retries an unavailable thread and child immediately without discarding earlier replies', async () => {
	const ctx = context();
	const parent = post(1);
	await ctx.db.save('posts', [parent], ctx.signal);
	let attempt = 0;
	const thread = (post: Post) => ({ $type: 'app.bsky.feed.defs#threadViewPost', post });
	const blocked = { $type: 'app.bsky.feed.defs#blockedPost', uri: parent.uri };
	const api = new Client({
		handler: async () => {
			attempt++;
			if (attempt === 1) return Response.json({ error: 'Unavailable' }, { status: 503 });
			return Response.json({
				thread:
					attempt === 2
						? blocked
						: {
								...thread(parent),
								replies: attempt === 3 ? [blocked, thread(fixture(4))] : [thread(fixture(7))]
							}
			});
		}
	});
	const pass = () => sync(ctx, 'replies', demoDid, api, api, true);
	await expect(pass()).rejects.toThrow();
	for (let i = 0; i < 2; i++) {
		expect(await pass()).toBe('partial');
		expect(await ctx.db.threadMeta.get(parent.uri)).toBeUndefined();
	}
	expect(await pass()).toBeUndefined();
	expect(await pass()).toBeUndefined();
	expect(attempt).toBe(4);
	expect(await ctx.db.threadMeta.get(parent.uri)).toBeDefined();
	expect((await ctx.db.posts.where('sources').equals('replies').primaryKeys()).sort()).toEqual(
		[fixture(4).uri, fixture(7).uri].sort()
	);
});

it('seeks past omitted parents despite daily visits, rotates unresolved rows and checks late inserts', async () => {
	const ctx = context();
	let now = Date.now();
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	const parents = Array.from({ length: 251 }, (_, i) => ({
		...post(i),
		sources: ['posts'] as ['posts'],
		savedAt: 1,
		fetchedAt: 1
	}));
	await ctx.db.posts.bulkPut(parents);
	const reads = vi.spyOn(ctx.db.threadMeta, 'bulkGet');
	const seen: string[] = [];
	let recover = false;
	const api = new Client({
		handler: async (path) => {
			const batch = query(path).getAll('uris');
			seen.push(...batch);
			return Response.json({
				posts: batch
					.filter((uri) => recover || uri === parents[0].uri)
					.map((uri) => ({ ...post(0), uri, replyCount: 0 }))
			});
		}
	});
	const pass = async () => {
		const before = seen.length;
		const status = await sync(ctx, 'replies', demoDid, api, api, true);
		expect(seen.length - before).toBeLessThanOrEqual(100);
		return status;
	};
	expect(await pass()).toBe('paused');
	for (let i = 0; i < 3; i++) {
		now += 86_400_000;
		expect(await pass()).toBe('paused');
	}
	expect(await pass()).toBe('partial');
	expect(new Set(seen).size).toBe(251);
	expect(await ctx.db.threadMeta.count()).toBe(1);
	recover = true;
	for (let i = 0; i < 5; i++) if (!(await pass())) break;
	expect(await ctx.db.threadMeta.count()).toBe(251);
	const late = { ...post(999), replyCount: 0 };
	await ctx.db.save('posts', [late], ctx.signal);
	expect(await pass()).toBeUndefined();
	expect(await ctx.db.threadMeta.get(late.uri)).toBeDefined();
	expect(reads.mock.calls.every(([keys]) => keys.length <= 100)).toBe(true);
});
