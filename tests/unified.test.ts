import 'fake-indexeddb/auto';
import { it, expect, describe } from 'vitest';
import { Archive, type Source } from '../src/lib/db';
import { Collection } from '../src/lib/collection';
import { demoDid, fixture } from '../src/lib/fixtures';
import { indexPost, parse } from '../src/lib/query';
import { scope } from '../src/lib/scope';
import { readLink } from '../src/lib/search-link';
import { options, queryParts } from '../src/lib/search-box';
import { collect } from '../src/lib/sync';

const day = 86400000;
const start = Date.UTC(2026, 0, 1);
const at = (n: number) => start + n * day;
const iso = (n: number) => new Date(at(n)).toISOString();
const ids = Array.from({ length: 521 }, (_, i) => i);
const index = new Collection(demoDid);
for (const i of ids.toReversed()) {
	const post = fixture(1);
	const sources: Source[] = [];
	if (i % 2 === 0) sources.push('likes');
	if (i % 3 === 0) sources.push('reposts');
	if (i % 5 === 0 || i % 7 === 0) sources.push('bookmarks');
	if (i % 11 === 0) sources.push('replies');
	if (!sources.length) sources.push('posts');
	const record = {
		text: i % 4 ? 'train' : 'tram',
		reply: i % 13 === 0 ? {} : undefined,
		createdAt: iso(i % 6)
	};
	const entry = indexPost(
		{
			...post,
			uri: `${post.uri}-${String(i).padStart(3, '0')}`,
			record,
			sources,
			activity: i % 17 ? { likes: at(i % 8), reposts: at(12 - (i % 5)) } : undefined
		},
		{
			...(i % 5 === 0 ? { eurosky: iso(i % 9) } : {}),
			...(i % 7 === 0 ? { blacksky: iso(16) } : {})
		}
	);
	index.put(entry);
	if (i % 2 === 0) index.put(entry);
}
const cases: [string, (i: number) => boolean, (i: number) => number][] = [
	[
		'in:likes in:reposts',
		(i) => i % 2 === 0 || i % 3 === 0,
		(i) => (i % 17 === 0 ? -1 : i % 3 === 0 ? 12 - (i % 5) : i % 8)
	],
	[
		'in:bookmarks in:likes train',
		(i) => (i % 2 === 0 || i % 5 === 0 || i % 7 === 0) && i % 4 !== 0,
		(i) =>
			Math.max(
				i % 7 === 0 ? 16 : -1,
				i % 5 === 0 ? i % 9 : -1,
				i % 2 === 0 && i % 17 !== 0 ? i % 8 : -1
			)
	],
	['provider:eurosky', (i) => i % 5 === 0, (i) => i % 9],
	[
		'provider:eurosky provider:blacksky',
		(i) => i % 5 === 0 || i % 7 === 0,
		(i) => (i % 7 === 0 ? 16 : i % 9)
	],
	[
		'in:likes provider:eurosky',
		(i) => i % 2 === 0 && i % 5 === 0,
		(i) => (i % 17 === 0 ? -1 : i % 8)
	],
	[
		'in:likes in:reposts provider:blacksky',
		(i) => (i % 2 === 0 || i % 3 === 0) && i % 7 === 0,
		(i) => (i % 17 === 0 ? -1 : i % 3 === 0 ? 12 - (i % 5) : i % 8)
	],
	['in:replies -is:reply', (i) => i % 11 === 0 && i % 13 !== 0, () => -1],
	[
		'in:likes since:2026-01-03 acted:2026-01-03 before:2026-01-07',
		(i) => i % 2 === 0 && i % 6 >= 2 && i % 17 !== 0 && i % 8 >= 2 && i % 8 < 6,
		(i) => i % 8
	],
	['in:reposts in:bookmarks acted:2026-01-15', (i) => i % 7 === 0, () => 16]
];
describe('one URI per result with independent expected sets, activities and tie breaks', () => {
	for (const [q, accept, score] of cases)
		it(q, () => {
			const expected = ids
				.filter(accept)
				.sort((a, b) => score(b) - score(a) || (b % 6) - (a % 6) || a - b);
			const rows = index.find(q, 'Latest interaction');
			expect(rows.map((e) => Number(e.uri.slice(-3)))).toEqual(expected);
			const selection = scope(parse(q).filters);
			for (const [n, i] of expected.entries())
				expect(selection.interaction(rows[n])).toBe(score(i) < 0 ? undefined : at(score(i)));
		});
	it('preserves quotes, highlights valid operators only and accepts old links without overriding explicit groups', () => {
		const text = '"in:likes" in:replies in:posts provider:eurosky in:bad -in:likes';
		expect(
			queryParts(text)
				.filter((p) => p.filter)
				.map((p) => p.text)
		).toEqual(['in:replies', 'in:posts', 'provider:eurosky']);
		expect(options('in:re', 'in:re', [], []).map((r) => r.insert)).toEqual([
			'in:reposts',
			'in:replies'
		]);
		expect(options('provider:eu', 'provider:eu', [], [])[0].insert).toBe('provider:eurosky');
		expect(readLink('#source=likes', '?q=train')).toMatchObject({
			q: 'in:likes train',
			sensitive: false
		});
		expect(readLink('#q=in:reposts', '?source=bookmarks')).toMatchObject({
			q: 'in:reposts',
			sensitive: true
		});
		expect(readLink('#q=provider:bluesky', '')).toMatchObject({ sensitive: true });
	});
	it('retains the newest real date per action, never guesses a legacy date and redacts memberships', async () => {
		const db = new Archive(crypto.randomUUID());
		const signal = new AbortController().signal;
		const post = fixture(0),
			legacy = fixture(3);
		await db.posts.put({ ...legacy, sources: ['likes'], savedAt: at(21), fetchedAt: at(22) });
		for (const [source, n] of [
			['likes', 5],
			['reposts', 12],
			['likes', 2]
		] as const)
			await db.save(source, [post], signal, undefined, { dates: { [post.uri]: at(n) } });
		await db.save('bookmarks', [post], signal, undefined, {
			bookmarks: { provider: 'eurosky', dates: new Map([[post.uri, iso(17)]]) }
		});
		const stored = await db.posts.get(post.uri);
		expect(stored?.activity).toEqual({ likes: at(5), reposts: at(12) });
		expect(await db.page('public', [post.uri])).toEqual([post]);
		const local = new Collection(demoDid);
		for (const p of await db.posts.toArray()) local.put(indexPost(p));
		expect(local.find('in:likes', 'Latest interaction').map((e) => e.uri)).toEqual([
			post.uri,
			legacy.uri
		]);
		expect(local.find('in:likes acted:2026-01-01', 'Newest').map((e) => e.uri)).toEqual([post.uri]);
		expect(local.find('in:likes acted:2026-01-08', 'Newest')).toEqual([]);
		db.close();
	});
	it('bounds warm public and bookmark history independently across membership updates', () => {
		const archive = new Collection(demoDid);
		const put = (n: number, sources: Source[]) =>
			archive.put(indexPost({ ...fixture(n), sources }));
		put(0, ['likes', 'bookmarks']);
		put(1, ['replies']);
		put(2, ['bookmarks']);
		put(2, ['bookmarks']);
		expect(archive.reusable(2)).toBe(true);
		expect(archive.find('', 'Newest').map((e) => e.uri)).toEqual([fixture(0).uri, fixture(1).uri]);
		expect(archive.suggest('from', 'nina')).toEqual([]);
		expect(archive.suggest('from', 'nina', 'in:bookmarks')).toEqual(['nina.example.com']);
		put(2, ['bookmarks', 'likes']);
		expect(archive.find('', 'Newest')).toHaveLength(3);
		expect(archive.reusable(2)).toBe(false);
		put(3, ['bookmarks']);
		put(4, ['bookmarks']);
		expect(archive.reusable(3)).toBe(false);
	});
	it('pauses at a committed page budget and checks the head before continuing the tail', async () => {
		const db = new Archive(crypto.randomUUID());
		const ctx = { db, changed: () => {}, signal: new AbortController().signal, pageBudget: 2 };
		const calls: string[] = [];
		const read = async (cursor = '0') => {
			calls.push(cursor);
			const n = Number(cursor);
			return { keys: [cursor], posts: [fixture(n)], cursor: n === 2 ? undefined : String(n + 1) };
		};
		expect(await collect(ctx, 'likes', read)).toBe('paused');
		expect((await db.checkpoint('likes')).cursor).toBe('2');
		expect(await collect(ctx, 'likes', read)).toBeUndefined();
		expect(calls).toEqual(['0', '1', '0', '2']);
		expect(await db.posts.count()).toBe(3);
		db.close();
	});
});
