import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { Archive } from '../src/lib/db';
import { step, shouldWake } from '../src/lib/auto-sync';
import { collect } from '../src/lib/sync';
import { fixture } from '../src/lib/fixtures';

function setup() {
	let time = 1_800_000_000_000;
	vi.spyOn(Date, 'now').mockImplementation(() => time);
	vi.stubGlobal('navigator', {
		locks: { request: (_key: string, _options: unknown, run: () => Promise<unknown>) => run() }
	});
	const id = crypto.randomUUID();
	const db = new Archive(id);
	const signal = new AbortController().signal;
	return { db, id, signal, advance: (ms: number) => (time += ms) };
}
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('paces a long import across reopens, coalesces tabs and stops at completion until stale', async () => {
	const { id, db, signal, advance } = setup();
	const read = vi.fn(async (cursor = '0') => ({
		keys: [cursor],
		posts: [fixture(Number(cursor))],
		cursor: cursor === '12' ? undefined : String(Number(cursor) + 1)
	}));
	const pass = (archive: Archive) =>
		step(
			archive,
			'likes',
			signal,
			async (continuation) =>
				(await collect({ db: archive, signal, changed: () => {}, continuation }, 'likes', read)) ??
				'synced'
		);
	const other = new Archive(id);
	expect((await pass(db)).status).toBe('paused');
	await pass(other);
	expect(read).toHaveBeenCalledTimes(5);
	advance(10_000);
	expect((await pass(other)).status).toBe('paused');
	advance(10_000);
	expect((await pass(db)).status).toBe('synced');
	expect(await db.posts.count()).toBe(13);
	expect(read).toHaveBeenCalledTimes(15);
	advance(14 * 60_000);
	await pass(db);
	expect(read).toHaveBeenCalledTimes(15);
	advance(60_000);
	await pass(db);
	expect(read).toHaveBeenCalledTimes(16);
});
it('backs off permanent failures, stops stalled cursors, and isolates provider jobs', async () => {
	const { db, signal, advance } = setup();
	const fail = vi.fn(async () => {
		throw Error('offline');
	});
	const attempt = () => step(db, 'eurosky', signal, fail);
	expect((await attempt()).delay).toBe(60_000);
	advance(60_000);
	expect((await attempt()).delay).toBe(120_000);
	advance(61_000);
	await attempt();
	expect(fail).toHaveBeenCalledTimes(2);
	advance(60_000);
	expect(shouldWake(await attempt())).toBe(true);
	advance(240_000);
	expect(shouldWake(await attempt())).toBe(false);
	expect(fail).toHaveBeenCalledTimes(4);
	const recovered = await step(db, 'eurosky', signal, async () => 'synced', true);
	expect(recovered.status).toBe('synced');
	expect(shouldWake(recovered)).toBe(true);
	const stalled = vi.fn(async () => 'paused' as const);
	expect((await step(db, 'bluesky', signal, stalled)).status).toBe('partial');
	advance(60_000);
	await step(db, 'bluesky', signal, stalled);
	expect(stalled).toHaveBeenCalledOnce();
	for (const [i, cursor] of ['a', 'b', 'c', 'a'].entries()) {
		const next = await step(db, 'reposts', signal, async () => {
			await db.meta.put({ source: 'reposts', cursor });
			return 'paused';
		});
		expect(next.status).toBe(i === 3 ? 'partial' : 'paused');
		advance(10_000);
	}
	expect(await db.meta.get('sync:reposts')).toMatchObject({ status: 'partial' });
	expect((await step(db, 'blacksky', signal, async () => 'synced')).status).toBe('synced');
});
