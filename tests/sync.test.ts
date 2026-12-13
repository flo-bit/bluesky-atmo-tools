import 'fake-indexeddb/auto';
import { Client } from '@atcute/client';
import { describe, expect, it, vi } from 'vitest';
import { Archive } from '../src/lib/db';
import { demoDid, fixture } from '../src/lib/fixtures';
import { collect, sync, refreshBookmarks } from '../src/lib/sync';
import { bookmarkScope } from '../src/lib/bookmarks';

function context() {
	const controller = new AbortController();
	return {
		db: new Archive(crypto.randomUUID()),
		controller,
		signal: controller.signal,
		changed: vi.fn()
	};
}

describe('local sync', () => {
	it('deduplicates across sources and isolates account data', async () => {
		const { db, signal } = context();
		await Promise.all([
			db.save('likes', [fixture(0), fixture(0)], signal),
			db.save('bookmarks', [fixture(0)], signal)
		]);
		const posts = await db.posts.toArray();
		expect(posts).toHaveLength(1);
		expect(posts[0].sources.sort()).toEqual(['bookmarks', 'likes']);
		expect(await context().db.posts.count()).toBe(0);
	});
	it('checkpoints only successful pages, resumes the tail and checks the new head', async () => {
		const ctx = context();
		await expect(
			collect(ctx, 'likes', async (cursor) => {
				if (cursor) throw Error('offline');
				return { keys: ['b'], posts: [fixture(1)], cursor: 'tail' };
			})
		).rejects.toThrow('offline');
		const read = vi.fn(async (cursor?: string) =>
			cursor
				? { keys: ['a'], posts: [fixture(2)] }
				: { keys: ['c', 'b'], posts: [fixture(0), fixture(1)], cursor: 'tail' }
		);
		await collect(ctx, 'likes', read);
		expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, 'tail']);
		expect(await ctx.db.posts.count()).toBe(3);
		expect(await ctx.db.meta.get('likes')).toEqual({ source: 'likes', head: 'c' });
	});
	it('recovers once from an expired pagination cursor without losing saved posts', async () => {
		const ctx = context();
		await ctx.db.save('bookmarks', [fixture(1)], ctx.signal, {
			source: 'bookmarks',
			head: 'previous',
			cursor: 'expired'
		});
		const read = vi.fn(async (cursor?: string) => {
			if (cursor) throw Object.assign(new Error('Invalid cursor'), { status: 400 });
			return { keys: ['fresh'], posts: [fixture(0)] };
		});
		await collect(ctx, 'bookmarks', read);
		expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, 'expired', undefined]);
		expect(await ctx.db.posts.count()).toBe(2);
	});
	it('commits historical progress through a failed head without advancing the head boundary', async () => {
		const ctx = { ...context(), pageBudget: 2 };
		await ctx.db.meta.put({ source: 'likes', head: 'a', cursor: 'old' });
		await expect(
			collect(ctx, 'likes', async (cursor) => {
				if (!cursor) throw Error('failed head');
				return { keys: ['b'], posts: [fixture(2)], cursor: 'older' };
			})
		).rejects.toThrow('failed head');
		expect(await ctx.db.checkpoint('likes')).toEqual({
			source: 'likes',
			head: 'a',
			cursor: 'older'
		});
		expect(await ctx.db.posts.count()).toBe(1);
	});
	it('restarts an expired recent gap independently from the historical cursor', async () => {
		const ctx = { ...context(), pageBudget: 3 };
		await ctx.db.meta.put({
			source: 'likes',
			head: 'a',
			catchup: { first: 'b', cursor: 'expired' },
			cursor: 'old'
		});
		const read = async (cursor?: string) => {
			if (cursor === 'expired') throw Object.assign(Error('expired'), { status: 400 });
			if (cursor === 'old') return { keys: ['previous'], posts: [fixture(3)] };
			if (cursor === 'gap')
				return { keys: ['b', 'a'], posts: [fixture(1), fixture(2)], cursor: 'old' };
			return { keys: ['c'], posts: [fixture(0)], cursor: 'gap' };
		};
		expect(await collect(ctx, 'likes', read)).toBe('paused');
		expect(await ctx.db.checkpoint('likes')).toEqual({
			source: 'likes',
			head: 'a',
			catchup: { first: 'c', cursor: 'gap' }
		});
		expect(await collect(ctx, 'likes', read)).toBeUndefined();
		expect(await ctx.db.checkpoint('likes')).toEqual({ source: 'likes', head: 'c' });
		expect(await ctx.db.posts.count()).toBe(4);
	});
	it('does not commit a late response from a cancelled account', async () => {
		const ctx = context();
		await expect(
			collect(ctx, 'posts', async () => {
				ctx.controller.abort();
				return { keys: ['a'], posts: [fixture(3)] };
			})
		).rejects.toThrow();
		expect(await ctx.db.posts.count()).toBe(0);
		expect(await ctx.db.meta.count()).toBe(0);
		expect(ctx.changed).not.toHaveBeenCalled();
	});
	it('uses only the authenticated AppView proxy for bookmarks, skipping missing posts', async () => {
		const ctx = context();
		const requests: Request[] = [];
		const client = new Client({
			handler: async (path, init) => {
				requests.push(new Request(new URL(path, 'https://pds.example.com'), init));
				return Response.json({
					bookmarks: [
						fixture(0),
						{ $type: 'app.bsky.feed.defs#notFoundPost', uri: fixture(1).uri }
					].map((item) => ({
						item,
						subject: { uri: item.uri, cid: 'fixture' },
						createdAt: '2026-03-01T00:00:00.000Z'
					}))
				});
			}
		});
		const grants = [bookmarkScope('bluesky')];
		vi.stubGlobal('navigator', {
			locks: { request: (_key: string, _options: unknown, run: () => Promise<void>) => run() }
		});
		try {
			expect(
				await refreshBookmarks(
					ctx,
					'bluesky',
					demoDid,
					client,
					{ did: demoDid, grantedScope: grants, requestedScope: null },
					true
				)
			).toBe('partial');
		} finally {
			vi.unstubAllGlobals();
		}
		expect(requests).toHaveLength(1);
		expect(requests[0].headers.get('atproto-proxy')).toBe('did:web:api.bsky.app#bsky_appview');
		expect(await ctx.db.posts.toArray()).toMatchObject([
			{ uri: fixture(0).uri, sources: ['bookmarks'] }
		]);
	});
	it('hydrates public records in bounded batches and never checkpoints a failed batch', async () => {
		const ctx = context();
		const uris = Array.from({ length: 26 }, (_, i) => fixture(0).uri + i);
		const repo = new Client({
			handler: async () =>
				Response.json({
					records: uris.map((uri, i) => ({ uri: `activity-${i}`, value: { subject: { uri } } }))
				})
		});
		const sizes: number[] = [];
		const api = new Client({
			handler: async (path) => {
				const batch = new URL(path, 'https://api.example.com').searchParams.getAll('uris');
				sizes.push(batch.length);
				if (sizes.length === 2)
					return Response.json({ error: 'RateLimitExceeded' }, { status: 429 });
				return Response.json({ posts: batch.map((uri) => ({ ...fixture(0), uri })) });
			}
		});
		await expect(sync(ctx, 'likes', demoDid, repo, api)).rejects.toThrow();
		expect(await ctx.db.meta.count()).toBe(0);
		await sync(ctx, 'likes', demoDid, repo, api);
		expect(sizes).toEqual([25, 1, 25, 1]);
		expect(await ctx.db.posts.count()).toBe(26);
	});
	it('retries omitted subjects after a moving head; dedupes and ignores extra posts', async () => {
		const ctx = context();
		const records = [0, 1, 1].map((i, n) => ({
			uri: `activity-${n}`,
			value: { subject: { uri: fixture(i).uri } }
		}));
		const repo = new Client({ handler: async () => Response.json({ records }) });
		const batches: string[][] = [];
		const api = new Client({
			handler: async (path) => {
				batches.push(new URL(path, 'https://api.example.com').searchParams.getAll('uris'));
				return Response.json({
					posts: batches.length === 1 ? [fixture(1), fixture(12)] : [fixture(0), fixture(1)]
				});
			}
		});
		await sync(ctx, 'reposts', demoDid, repo, api);
		expect(await ctx.db.posts.count()).toBe(1);
		expect((await ctx.db.checkpoint('reposts')).pending).toEqual([fixture(0).uri]);
		records.unshift(
			...Array.from({ length: 26 }, (_, n) => ({
				uri: `new${n}`,
				value: { subject: { uri: fixture(1).uri } }
			}))
		);
		await sync(ctx, 'reposts', demoDid, repo, api);
		expect(batches).toEqual([
			[fixture(0).uri, fixture(1).uri],
			[fixture(1).uri, fixture(0).uri]
		]);
		expect((await ctx.db.checkpoint('reposts')).pending).toBeUndefined();
		expect(await ctx.db.posts.count()).toBe(2);
	});
	it('keeps the newest subject activity across deduplication and a delayed hydration', async () => {
		const ctx = context();
		const post = fixture(0);
		const records = ['2026-03-05T00:00:00Z', '2026-03-02T00:00:00Z'].map((createdAt, i) => ({
			uri: `activity-${i}`,
			value: { createdAt, subject: { uri: post.uri } }
		}));
		const repo = new Client({ handler: async () => Response.json({ records }) });
		let missing = true;
		const api = new Client({
			handler: async () => Response.json({ posts: missing ? [] : [post] })
		});
		await sync(ctx, 'likes', demoDid, repo, api);
		const date = Date.parse('2026-03-05T00:00:00Z');
		expect((await ctx.db.checkpoint('likes')).pendingDates).toEqual({ [post.uri]: date });
		records.length = 0;
		missing = false;
		await sync(ctx, 'likes', demoDid, repo, api);
		expect((await ctx.db.posts.get(post.uri))?.activity).toEqual({ likes: date });
		expect((await ctx.db.checkpoint('likes')).pendingDates).toBeUndefined();
	});
	it('limits hydration on unchanged pages and commits updated counters with a monotonic revision', async () => {
		const ctx = context();
		const records = Array.from({ length: 100 }, (_, i) => ({
			uri: `activity-${i}`,
			value: { subject: { uri: fixture(0).uri + i } }
		}));
		const repo = new Client({ handler: async () => Response.json({ records }) });
		let score = 1;
		let calls = 0;
		const api = new Client({
			handler: async (path) => {
				calls++;
				const uris = new URL(path, 'https://api.example.com').searchParams.getAll('uris');
				return Response.json({
					posts: uris.map((uri) => ({ ...fixture(0), uri, likeCount: score }))
				});
			}
		});
		await sync(ctx, 'likes', demoDid, repo, api);
		expect(calls).toBe(4);
		const previous = await ctx.db.revision();
		score = 400;
		await sync(ctx, 'likes', demoDid, repo, api);
		expect(calls).toBe(5);
		const delta = await ctx.db.posts.where('fetchedAt').above(previous!.stamp).toArray();
		expect(delta).toHaveLength(25);
		expect(delta.every((p) => p.likeCount === 400)).toBe(true);
	});
	it('rejects repeated opaque cursors without marking the incomplete source done', async () => {
		const ctx = context();
		let n = 0;
		await expect(
			collect(ctx, 'likes', async () => ({
				keys: [String(n)],
				posts: [fixture(n++)],
				cursor: 'same'
			}))
		).rejects.toThrow('Repeated cursor');
		expect(await ctx.db.checkpoint('likes')).toMatchObject({ cursor: 'same' });
		expect(await ctx.db.posts.count()).toBe(1);
	});
	it('retains older snapshots and probes stale zero counts outside the current posts page', async () => {
		const ctx = context();
		const own = fixture(3);
		const then = Date.now() - 86400000;
		// Simulate the original v2 archive before revision stamps existed.
		await ctx.db.posts.put({
			...own,
			sources: ['posts', 'bookmarks'],
			savedAt: then,
			fetchedAt: then,
			replyCount: 0
		});
		await ctx.db.meta.put({ source: 'posts', head: own.uri });
		const repo = new Client({ handler: async () => Response.json({ records: [] }) });
		const api = new Client({
			handler: async (path) =>
				path.includes('getPosts')
					? Response.json({ posts: [own] })
					: Response.json({
							thread: {
								$type: 'app.bsky.feed.defs#threadViewPost',
								post: own,
								replies: [
									{ $type: 'app.bsky.feed.defs#blockedPost', uri: fixture(5).uri, blocked: true },
									{ $type: 'app.bsky.feed.defs#threadViewPost', post: fixture(4) }
								]
							}
						})
		});
		await sync(ctx, 'replies', demoDid, repo, api);
		expect(await ctx.db.posts.get(own.uri)).toMatchObject({
			sources: ['posts', 'bookmarks'],
			savedAt: then,
			replyCount: own.replyCount
		});
		expect(await ctx.db.posts.where('sources').equals('replies').primaryKeys()).toEqual([
			fixture(4).uri
		]);
	});
	it('loads direct replies even before Posts was opened and avoids refetching fresh threads', async () => {
		const ctx = context();
		const own = fixture(3);
		const repo = new Client({
			handler: async () => Response.json({ records: [{ uri: own.uri, value: own.record }] })
		});
		const threads = vi.fn(() =>
			Response.json({
				thread: {
					$type: 'app.bsky.feed.defs#threadViewPost',
					post: own,
					replies: [{ $type: 'app.bsky.feed.defs#threadViewPost', post: fixture(4) }]
				}
			})
		);
		const api = new Client({
			handler: async (path) =>
				path.includes('getPosts') ? Response.json({ posts: [own] }) : threads()
		});
		await sync(ctx, 'replies', demoDid, repo, api);
		await sync(ctx, 'replies', demoDid, repo, api);
		expect(threads).toHaveBeenCalledOnce();
		expect(await ctx.db.posts.where('sources').equals('replies').primaryKeys()).toEqual([
			fixture(4).uri
		]);
	});
});
