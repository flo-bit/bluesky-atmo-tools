import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@atcute/client';
import { bootstrap } from '../src/lib/bootstrap';
import { download, maxBytes } from '../src/lib/repo-fetch';
import { pack, parseRepo } from '../src/lib/repo';
import { Archive, type Post } from '../src/lib/db';
import { sync } from '../src/lib/sync';
import { fixture } from '../src/lib/fixtures';
import { date, did, pds, rev, snapshot, subject } from './snapshot';

const sample = snapshot(241);
afterEach(() => vi.unstubAllGlobals());
it('verifies a flat tree against an independently built CAR and the current PDS commit', async () => {
	const { star, car, head } = await sample;
	const parsed = await parseRepo(star, did, head, true);
	expect(await parseRepo(car, did, head, false)).toEqual(parsed);
	expect(Object.keys(parsed)).toEqual(['likes', 'posts', 'reposts']);
	expect(parsed.posts).toHaveLength(241);
	expect(JSON.stringify(parsed)).not.toContain('Sample post');
	for (const [body, flat] of [
		[star, true],
		[car, false]
	] as const) {
		await expect(parseRepo(body, 'did:plc:other', head, flat)).rejects.toThrow();
		await expect(parseRepo(body, did, { ...head, rev: 'old' }, flat)).rejects.toThrow();
		await expect(parseRepo(body, did, { ...head, cid: 'wrong' }, flat)).rejects.toThrow();
		await expect(parseRepo(body.subarray(0, -1), did, head, flat)).rejects.toThrow();
		const corrupt = body.slice().map((b, i) => (i === body.length - 3 ? b ^ 1 : b));
		await expect(parseRepo(corrupt, did, head, flat)).rejects.toThrow();
	}
	const last = star.indexOf('app.bsky.graph.follow/');
	await expect(parseRepo(star.subarray(0, last - 1), did, head, true)).rejects.toThrow();
});

it('passes only the DID and PDS origin to the worker and terminates on account cancellation', async () => {
	const sent = vi.fn(),
		stopped = vi.fn();
	vi.stubGlobal(
		'Worker',
		class {
			postMessage = sent;
			terminate = stopped;
		}
	);
	const controller = new AbortController();
	const pending = bootstrap(did, pds + '/path?unexpected=private')(controller.signal);
	expect(sent).toHaveBeenCalledWith({ did, pds });
	controller.abort();
	await expect(pending).resolves.toBeNull();
	expect(stopped).toHaveBeenCalledOnce();
});

it.each(['current', 'missing', 'lagging', 'oversized'])(
	'requests only anonymous public data: %s mirror',
	async (mode) => {
		const { star, car, head } = await sample;
		const requests: string[] = [];
		vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
			requests.push(url);
			expect(options).toMatchObject({
				credentials: 'omit',
				referrerPolicy: 'no-referrer',
				redirect: 'error',
				cache: 'no-store'
			});
			expect(options.headers).toBeUndefined();
			if (requests.length === 1) return Response.json(head);
			if (requests.length === 2)
				return mode === 'missing'
					? new Response(null, { status: 404 })
					: Response.json({ did, rev: mode === 'lagging' ? 'prior' : rev, active: true });
			if (mode === 'oversized')
				return new Response('body', { headers: { 'content-length': String(maxBytes + 1) } });
			return new Response(new Uint8Array(mode === 'current' ? star : car));
		});
		const result = download({ did, pds }, new AbortController().signal);
		if (mode === 'oversized') await expect(result).rejects.toThrow();
		else expect((await result).likes).toHaveLength(241);
		const mirror = 'https://hubble.microcosm.blue';
		const suffix = '?did=' + encodeURIComponent(did);
		expect(requests).toEqual([
			`${pds}/xrpc/com.atproto.sync.getLatestCommit${suffix}`,
			`${mirror}/xrpc/com.atproto.sync.getRepoStatus${suffix}`,
			mode === 'current' || mode === 'oversized'
				? `${mirror}/xrpc/com.atproto.sync.getRepo${suffix}&accept=star-lite`
				: `${pds}/xrpc/com.atproto.sync.getRepo${suffix}`
		]);
	}
);

it.each(['success', 'cancel', 'missing', 'mismatch', 'failure', 'lost page', 'catchup'])(
	'publishes the head first, stages once, and resumes atomically: %s',
	async (mode) => {
		const { star, head } = await sample;
		const data = await parseRepo(star, did, head, true);
		const db = new Archive(crypto.randomUUID());
		let controller = new AbortController();
		let fail = true;
		const bootstrap = vi.fn(async () => {
			expect(await db.posts.count()).toBe(100);
			if (mode === 'missing') throw Error('unavailable');
			return pack(mode === 'mismatch' ? { ...data, likes: data.likes.slice(1) } : data);
		});
		let tails = 0;
		let added = false;
		const client = new Client({
			handler: async (path) => {
				const params = new URL(path, pds).searchParams;
				const likes = params.get('collection')?.endsWith('like');
				const list = likes ? data.likes : data.reposts;
				if (likes && added && !params.has('cursor')) {
					return Response.json({
						records: Array.from({ length: 100 }, (_, i) => ({
							uri: `at://${did}/app.bsky.feed.like/new${i}`,
							value: { createdAt: date, subject: { uri: subject(300 + i) } }
						})),
						cursor: '0'
					});
				}
				const start = Number(params.get('cursor'));
				if (start) tails++;
				return Response.json({
					records: list.slice(start, start + 100),
					cursor: start + 100 < list.length ? String(start + 100) : undefined
				});
			}
		});
		const api = new Client({
			handler: async (path) => {
				const uris = new URL(path, pds).searchParams.getAll('uris');
				if (fail && uris.includes(subject(140))) {
					fail = false;
					if (mode === 'cancel') controller.abort();
					if (mode === 'failure') return new Response(null, { status: 429 });
				}
				return Response.json({ posts: uris.map((uri) => ({ ...fixture(1), uri })) });
			}
		});
		const pass = (source: 'likes' | 'reposts', continuation = false) =>
			sync(
				{
					db,
					bootstrap,
					signal: controller.signal,
					changed: () => {},
					continuation,
					pageBudget: 2
				},
				source,
				did,
				client,
				api
			);
		try {
			if (mode === 'cancel' || mode === 'failure') {
				await expect(pass('likes')).rejects.toThrow();
				expect(await db.checkpoint('likes')).toMatchObject({ bulk: 1, cursor: '100' });
				expect(await db.posts.count()).toBe(100);
				controller = new AbortController();
			}
			for (const source of ['likes', 'reposts'] as const) {
				expect(await pass(source)).toBe('paused');
				if (mode === 'lost page' && source === 'likes') {
					await db.meta.delete('bulk:likes:2');
					expect(await pass(source, true)).toBe('paused');
				}
				if (mode === 'catchup' && source === 'likes') {
					added = true;
					expect(await pass(source, true)).toBeUndefined();
					expect((await db.checkpoint('likes')).head).toBe(`at://${did}/app.bsky.feed.like/new0`);
				}
				expect(await pass(source, true)).toBeUndefined();
				expect(await pass(source)).toBeUndefined();
				expect((await db.checkpoint(source)).cursor).toBeUndefined();
			}
			expect(bootstrap).toHaveBeenCalledOnce();
			expect(tails).toBe(
				mode === 'missing' ? 4 : mode === 'mismatch' || mode === 'lost page' ? 2 : 0
			);
			expect(await db.posts.count()).toBe(added ? 341 : 241);
			expect((await db.posts.get(subject(0) as Post['uri']))?.activity).toEqual({
				likes: Date.parse(date),
				reposts: Date.parse(date)
			});
			expect(await db.meta.where('source').startsWith('bulk:likes:').count()).toBe(0);
		} finally {
			await db.delete();
		}
	}
);
