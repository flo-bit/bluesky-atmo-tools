import 'fake-indexeddb/auto';
import { Client } from '@atcute/client';
import {
	upgradeScope,
	validateScope,
	hasCapability,
	preservesScopes
} from '@svelte-atproto/oauth/permissions';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { Archive, type Post } from '../src/lib/db';
import {
	providers,
	loginScopes,
	declaredScopes,
	bookmarkScope,
	capability,
	canRead,
	checkpointKey,
	type Provider
} from '../src/lib/bookmarks';
import { demoDid, fixture } from '../src/lib/fixtures';
import { refreshBookmarks } from '../src/lib/sync';
import { indexPost, search } from '../src/lib/query';

const locks = vi.fn(async (_name: string, _options: unknown, run: () => Promise<unknown>) => run());
beforeEach(() => {
	locks.mockClear();
	vi.stubGlobal('navigator', { locks: { request: locks } });
});
afterEach(() => vi.unstubAllGlobals());
const grants = { did: demoDid, requestedScope: declaredScopes, grantedScope: declaredScopes };
const ctx = () => ({
	db: new Archive(crypto.randomUUID()),
	signal: new AbortController().signal,
	changed: vi.fn()
});
const saved = '2026-10-05T05:30:00Z';
function mark(item: Post, createdAt: string | undefined = saved) {
	return { subject: { uri: item.uri, cid: item.cid }, createdAt, item };
}
function page(items: Post[], cursor?: string) {
	return Response.json({ bookmarks: items.map((p) => mark(p)), cursor });
}
function mock(read: (id: Provider, cursor: string | null) => Response | Promise<Response>) {
	const calls: { id: Provider; cursor: string | null }[] = [];
	const client = new Client({
		handler: async (path, init) => {
			const req = new Request(new URL(path, 'https://pds.example.test'), init);
			const url = new URL(req.url);
			expect(req.method).toBe('GET');
			expect(url.origin).toBe('https://pds.example.test');
			expect(url.pathname).toBe('/xrpc/app.bsky.bookmark.getBookmarks');
			expect(url.searchParams.get('limit')).toBe('100');
			const id = providers.find((p) => capability(p).aud === req.headers.get('atproto-proxy'));
			if (!id) throw Error('missing proxy');
			const cursor = url.searchParams.get('cursor');
			calls.push({ id, cursor });
			return read(id, cursor);
		}
	});
	return { calls, client };
}

describe('bookmark consent and routing', () => {
	it('validates the exact-method wildcard and preserves explicit legacy audience requests', () => {
		const wildcard = 'rpc:app.bsky.bookmark.getBookmarks?aud=*';
		expect(loginScopes).toEqual(['atproto', wildcard]);
		expect(validateScope(loginScopes, declaredScopes)).toEqual(loginScopes);
		const requested = ['atproto', bookmarkScope('bluesky')];
		expect(
			upgradeScope({
				declared: declaredScopes,
				requested,
				granted: requested,
				additional: wildcard
			})
		).toEqual([...requested, wildcard]);
		expect(preservesScopes(loginScopes, requested)).toBe(true);
		for (const id of providers) {
			expect(hasCapability(loginScopes, capability(id))).toBe(true);
			expect(
				canRead(id, demoDid, { ...grants, requestedScope: loginScopes, grantedScope: loginScopes })
			).toBe(true);
			expect(
				canRead(id, demoDid, { ...grants, requestedScope: ['atproto'], grantedScope: loginScopes })
			).toBe(false);
			expect(
				canRead(id, demoDid, { ...grants, requestedScope: null, grantedScope: loginScopes })
			).toBe(false);
			expect(
				canRead(id, demoDid, { ...grants, requestedScope: loginScopes, grantedScope: requested })
			).toBe(id === 'bluesky');
		}
		expect(
			hasCapability(loginScopes, {
				...capability('bluesky'),
				lxm: 'app.bsky.bookmark.createBookmark'
			})
		).toBe(false);
	});
	it('does not contact an unselected, declined, offline or wrong-account service', async () => {
		const c = ctx();
		const { client, calls } = mock(() => page([]));
		const reduced = { ...grants, grantedScope: ['atproto', bookmarkScope('bluesky')] };
		for (const permissions of [
			reduced,
			{ ...grants, requestedScope: null },
			{ ...grants, did: 'did:plc:other' }
		])
			expect(await refreshBookmarks(c, 'eurosky', demoDid, client, permissions, true)).toBe(
				'connect'
			);
		expect(await refreshBookmarks(c, 'blacksky', demoDid, client, grants, false)).toBe('offline');
		expect(calls).toHaveLength(0);
		expect(locks).not.toHaveBeenCalled();
		expect(await refreshBookmarks(c, 'bluesky', demoDid, client, reduced, true)).toBe('synced');
		expect(calls).toEqual([{ id: 'bluesky', cursor: null }]);
	});
	it('retains the newest known date per provider without changing post order or exposing it to another archive', async () => {
		const c = ctx(),
			shared = fixture(2);
		const dates = {
			bluesky: '2026-03-04T00:00:00Z',
			eurosky: '2026-07-12T00:00:00Z',
			blacksky: '2026-08-03T00:00:00Z'
		};
		const { client } = mock((id) =>
			Response.json({ bookmarks: [mark(shared, dates[id]), mark(shared, '2026-01-01T00:00:00Z')] })
		);
		await Promise.all(
			providers.map((id) => refreshBookmarks(c, id, demoDid, client, grants, true))
		);
		const [post] = await c.db.page('bookmarks', [shared.uri]);
		expect(post.bookmarkOrigins).toEqual(dates);
		expect(indexPost(post).date).toBe(Date.parse(shared.indexedAt));
		const separate = ctx();
		expect(await separate.db.page('bookmarks', [shared.uri])).toEqual([]);
		expect(await separate.db.meta.count()).toBe(0);
	});
	it('keeps independent locks, pagination, interrupted cursors, and retry with a moving head', async () => {
		const c = ctx();
		let retry = false;
		const { client, calls } = mock((id, cursor) => {
			if (id === 'eurosky' && cursor && !retry)
				return Response.json({ error: 'Unavailable' }, { status: 503 });
			if (cursor)
				return page([fixture(0), fixture(id === 'bluesky' ? 1 : id === 'eurosky' ? 2 : 3)]);
			return page(retry ? [fixture(4), fixture(0)] : [fixture(0)], id + '-cursor');
		});
		const load = (id: Provider) => refreshBookmarks(c, id, demoDid, client, grants, true);
		expect(await Promise.all(providers.map(load))).toEqual(['synced', 'unavailable', 'synced']);
		expect(new Set(locks.mock.calls.map(([key]) => key))).toEqual(
			new Set(providers.map((id) => `archive:${demoDid}:${checkpointKey(id)}`))
		);
		for (const id of providers)
			expect(calls.filter((r) => r.id === id).map((r) => r.cursor)).toEqual([null, id + '-cursor']);
		expect((await c.db.checkpoint('bookmarks:eurosky')).cursor).toBe('eurosky-cursor');
		expect(await c.db.posts.count()).toBe(3);
		const before = await c.db.checkpoint('bookmarks');
		retry = true;
		expect(await load('eurosky')).toBe('synced');
		expect(calls.slice(-2)).toEqual([
			{ id: 'eurosky', cursor: null },
			{ id: 'eurosky', cursor: 'eurosky-cursor' }
		]);
		expect(await c.db.checkpoint('bookmarks')).toEqual(before);
		expect(await c.db.posts.count()).toBe(5);
		const [same] = await c.db.page('bookmarks', [fixture(0).uri]);
		expect(same.bookmarkOrigins).toEqual({ bluesky: saved, eurosky: saved, blacksky: saved });
	});
	it('keeps unavailable subjects private, rejects mismatches and never publicly hydrates them', async () => {
		const c = ctx();
		await c.db.save('likes', [fixture(0)], c.signal);
		const { calls, client } = mock(() =>
			Response.json({
				bookmarks: [
					{
						...mark(fixture(0)),
						item: { $type: 'app.bsky.feed.defs#blockedPost', uri: fixture(0).uri, blocked: true }
					},
					{ ...mark(fixture(1)), item: fixture(2) }
				]
			})
		);
		expect(await refreshBookmarks(c, 'blacksky', demoDid, client, grants, true)).toBe('partial');
		expect(calls).toHaveLength(1);
		expect(await c.db.posts.count()).toBe(1);
		expect(await c.db.page('bookmarks', [fixture(0).uri, fixture(1).uri, fixture(2).uri])).toEqual(
			[]
		);
		expect(await c.db.meta.get(`bookmark:${fixture(0).uri}`)).toMatchObject({
			origins: { blacksky: saved }
		});
	});
	it('persists a later-page omission through a pause and reload, replays privately and never clears it on a shifted page', async () => {
		const archive = crypto.randomUUID();
		const c = { ...ctx(), db: new Archive(archive), pageBudget: 2 };
		const missing = fixture(5);
		let shifted = false;
		let expired = false;
		let recovered = false;
		const { client, calls } = mock((id, cursor) => {
			if (id !== 'eurosky') return page([fixture(0)]);
			if (!cursor) return page([fixture(1)], 'second');
			if (cursor === 'third') return page([fixture(2)]);
			if (expired) return Response.json({ error: 'InvalidCursor' }, { status: 400 });
			if (shifted) return page([fixture(3)], 'third');
			if (recovered) return page([missing], 'third');
			return Response.json({
				bookmarks: [
					{ ...mark(missing), item: { $type: 'app.bsky.feed.defs#notFoundPost', uri: missing.uri } }
				],
				cursor: 'third'
			});
		});
		const load = () => refreshBookmarks(c, 'eurosky', demoDid, client, grants, true);
		await refreshBookmarks(c, 'blacksky', demoDid, client, grants, true);
		const other = await c.db.checkpoint('bookmarks:blacksky');
		expect(await load()).toBe('paused');
		c.db.close();
		c.db = new Archive(archive);
		expect(await c.db.retries('eurosky', 1)).toMatchObject([
			{ uri: missing.uri, cursor: 'second' }
		]);
		shifted = true;
		expect(await load()).toBe('partial');
		expect(calls.slice(-3).map((c) => c.cursor)).toEqual([null, 'third', 'second']);
		expect(await c.db.posts.get(missing.uri)).toBeUndefined();
		shifted = false;
		expired = true;
		expect(await load()).toBe('partial');
		expect(await c.db.retries('eurosky', 1)).toHaveLength(1);
		expired = false;
		recovered = true;
		expect(await load()).toBe('synced');
		expect(calls.slice(-2)).toEqual([
			{ id: 'eurosky', cursor: null },
			{ id: 'eurosky', cursor: 'second' }
		]);
		expect(await c.db.retries('eurosky', 1)).toHaveLength(0);
		expect((await c.db.page('bookmarks', [missing.uri]))[0].bookmarkOrigins).toEqual({
			eurosky: saved
		});
		expect(await c.db.checkpoint('bookmarks:blacksky')).toEqual(other);
		expect(await c.db.page('public', [missing.uri])).toEqual([]);
	});
	it('never applies an old account response after cancellation', async () => {
		const controller = new AbortController();
		const c = { ...ctx(), signal: controller.signal };
		const { client } = mock(() => {
			controller.abort();
			return page([fixture(0)]);
		});
		await expect(refreshBookmarks(c, 'eurosky', demoDid, client, grants, true)).rejects.toThrow();
		expect(await c.db.meta.count()).toBe(0);
		expect(await c.db.posts.count()).toBe(0);
		expect(await ctx().db.page('bookmarks', [fixture(0).uri])).toEqual([]);
	});
});
describe('private local union', () => {
	for (const order of [providers, [...providers].reverse()])
		it(`merges by URI, not CID or text, in ${order.join(' → ')} order`, async () => {
			const c = ctx();
			const shared = fixture(2);
			const twin = { ...shared, uri: `${shared.uri}2` } as Post;
			const { client } = mock((id) =>
				page([{ ...shared, cid: `${shared.cid}${id}`, likeCount: id === 'bluesky' ? 99 : 5 }, twin])
			);
			for (const id of order) await refreshBookmarks(c, id, demoDid, client, grants, true);
			const rows = await c.db.page('bookmarks', [shared.uri, twin.uri]);
			expect(await c.db.posts.count()).toBe(2);
			expect(rows[0].likeCount).toBe(99);
			expect(
				search(
					rows.map((p) => indexPost(p)),
					'#maps has:image',
					demoDid,
					'Most liked'
				).map((p) => p.uri)
			).toEqual([twin.uri, shared.uri]);
			const refreshed = { ...shared, likeCount: 500 };
			await c.db.save('likes', [refreshed], c.signal);
			await refreshBookmarks(c, 'blacksky', demoDid, client, grants, true);
			const [updated] = await c.db.page('bookmarks', [shared.uri]);
			expect(updated.likeCount).toBe(500);
			expect(updated.bookmarkOrigins).toEqual({ bluesky: saved, blacksky: saved, eurosky: saved });
			const [publicView] = await c.db.page('likes', [shared.uri]);
			expect(publicView).toEqual(refreshed);
			expect(JSON.stringify(publicView)).not.toMatch(/bookmarks|eurosky|blacksky|bookmarkOrigins/);
			expect(await c.db.page('likes', [twin.uri])).toEqual([]);
		});
	it('reads legacy v2 Bluesky rows/checkpoints without rewriting them or losing dates on refresh', async () => {
		const c = ctx(),
			post = fixture(0);
		await c.db.posts.put({ ...post, sources: ['bookmarks'], savedAt: 5, fetchedAt: 9 });
		const legacy = { source: 'bookmarks' as const, tailCursor: 'tail', fetchCursor: 'interrupted' };
		await c.db.meta.put(legacy);
		expect((await c.db.page('bookmarks', [post.uri]))[0].bookmarkOrigins).toEqual({
			bluesky: null
		});
		const { client } = mock(() => page([post]));
		await refreshBookmarks(c, 'eurosky', demoDid, client, grants, true);
		expect(await c.db.checkpoint('bookmarks')).toEqual(legacy);
		const resume = mock(() => page([fixture(3)], 'fresh'));
		expect(
			await refreshBookmarks(
				{ ...c, pageBudget: 1 },
				'bluesky',
				demoDid,
				resume.client,
				grants,
				true
			)
		).toBe('paused');
		expect(resume.calls).toEqual([{ id: 'bluesky', cursor: null }]);
		expect(await c.db.checkpoint('bookmarks')).toMatchObject({ ...legacy, cursor: 'fresh' });
		const unknownDate = mock(() =>
			Response.json({ bookmarks: [{ subject: { uri: post.uri, cid: post.cid }, item: post }] })
		);
		await refreshBookmarks(c, 'eurosky', demoDid, unknownDate.client, grants, true);
		expect((await c.db.page('bookmarks', [post.uri]))[0].bookmarkOrigins).toEqual({
			bluesky: null,
			eurosky: saved
		});
		expect(await c.db.posts.get(post.uri)).toMatchObject({ savedAt: 5 });
	});
});
