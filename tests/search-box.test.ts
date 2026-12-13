import { describe, it, expect, vi } from 'vitest';
import { daysAgo, options, queryParts, replaceToken, toggle, tokenAt } from '../src/lib/search-box';
import { parse, indexPost } from '../src/lib/query';
import { demoDid, fixture } from '../src/lib/fixtures';
import { Collection } from '../src/lib/collection';
import { readFollowing } from '../src/lib/following';
import type { Post } from '../src/lib/db';

describe('editable archive query', () => {
	it('colors only filters actually applied, preserving quotes, spaces and unknown values', () => {
		const text =
			'coffee  "from:me" -"night trip" since:2026-02-29 from: lang:zzz has:cats #tag from:mina.example.com lang:pt -has:media until:2026-11-02 domain:https://Example.com/page';
		const parts = queryParts(text);
		expect(parts.map((p) => p.text).join('')).toBe(text);
		expect(parts.filter((p) => p.filter).map((p) => p.text)).toEqual([
			'#tag',
			'from:mina.example.com',
			'lang:pt',
			'-has:media',
			'until:2026-11-02',
			'domain:https://Example.com/page'
		]);
		expect(parse(text).filters.at(-1)?.value).toBe('example.com');
		expect(daysAgo(7, new Date('2026-10-03T23:15:00Z'))).toBe('2026-09-26');
	});
	it('replaces only the token under the caret and does not complete inside a phrase', () => {
		const text = 'cats fro dogs';
		const at = tokenAt(text, 7);
		expect(at).toEqual({ start: 5, end: 8, token: 'fro' });
		expect(replaceToken(text, at, 'from:', true)).toEqual({ text: 'cats from: dogs', caret: 10 });
		expect(replaceToken(text, at, 'from:alice.example')).toEqual({
			text: 'cats from:alice.example dogs',
			caret: 24
		});
		const mixed = 'ride -from:mi #bike';
		const where = tokenAt(mixed, 13);
		const item = options(mixed, where.token, [], ['mina.example'])[0];
		expect(replaceToken(mixed, where, item.insert).text).toBe('ride -from:mina.example #bike');
		const repeated = 'from:mina.example hello from:mi';
		expect(
			replaceToken(repeated, tokenAt(repeated, repeated.length), 'from:mina.example').text
		).toBe('hello from:mina.example ');
		expect(options('"from:mi', tokenAt('"from:mi', 8).token, [], [])).toEqual([]);
		const phrase = '"two from:alice words"';
		expect(options(phrase, tokenAt(phrase, 10).token, [], [])).toEqual([]);
	});
	it('replaces opposite toggles, not quoted words or unrelated authors', () => {
		expect(toggle('cats "has:media" HAS:media', 'has:video')).toBe('cats "has:media" has:video ');
		expect(toggle('from:@me from:mina', 'from:following')).toBe('from:mina from:following ');
		expect(toggle('is:reply', '-is:reply')).toBe('-is:reply ');
		expect(toggle('is:reply is:reply', 'is:reply')).toBe('');
	});
	it('matches image and video including quote media but not a plain link', () => {
		const c = new Collection(demoDid);
		for (const i of [0, 2, 9]) c.put(indexPost(fixture(i)));
		const quoted = {
			...fixture(1),
			embed: {
				$type: 'app.bsky.embed.recordWithMedia#view',
				media: fixture(9).embed,
				record: { record: { $type: 'app.bsky.embed.record#viewNotFound' } }
			}
		} as unknown as Post;
		c.put(indexPost(quoted));
		expect(c.find('has:media', 'Newest').map((e) => e.uri)).toEqual(
			[1, 2, 9].map((i) => fixture(i).uri)
		);
		expect(c.find('-has:media', 'Newest').map((e) => e.uri)).toEqual([fixture(0).uri]);
		expect(c.find('has:media has:quote', 'Newest').map((e) => e.uri)).toEqual([quoted.uri]);
	});
	it('matches by follow DID, not a handle or another cached set', () => {
		const c = new Collection(demoDid);
		for (const i of [0, 1, 6]) c.put(indexPost(fixture(i)));
		const query = 'from:following';
		expect(c.find(query, 'Newest', new Set([fixture(0).author.did]))).toHaveLength(2);
		expect(c.find(query, 'Newest', new Set([fixture(1).author.did])).map((e) => e.uri)).toEqual([
			fixture(1).uri
		]);
		expect(c.find('-from:following', 'Newest', new Set([fixture(0).author.did]))).toHaveLength(1);
	});
});
describe('explicit public follow lookup', () => {
	const page = (i: number, cursor?: string, subject = demoDid) =>
		Response.json({ subject: { did: subject }, follows: [fixture(i).author], cursor });
	it('sends only the owner DID and paging parameters; returns a complete deduplicated list', async () => {
		const request = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(page(0, 'first'))
			.mockResolvedValueOnce(page(6, 'last'))
			.mockResolvedValueOnce(page(1));
		expect(await readFollowing(demoDid, new AbortController().signal, request)).toEqual([
			fixture(0).author.did,
			fixture(1).author.did
		]);
		for (const [url, init] of request.mock.calls) {
			expect(String(url).split('?')[0]).toBe(
				'https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows'
			);
			const params = (url as URL).searchParams;
			expect(params.get('actor')).toBe(demoDid);
			expect([...params.keys()].every((k) => ['actor', 'cursor', 'limit'].includes(k))).toBe(true);
			expect(init).toMatchObject({
				credentials: 'omit',
				referrerPolicy: 'no-referrer',
				cache: 'no-store'
			});
		}
	});
	it('rejects partial, repeated, wrong-owner and cancelled responses', async () => {
		for (const second of [
			new Response(null, { status: 429 }),
			page(1, 'first'),
			page(1, undefined, fixture(2).author.did)
		]) {
			const request = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(page(0, 'first'))
				.mockResolvedValueOnce(second);
			await expect(readFollowing(demoDid, new AbortController().signal, request)).rejects.toThrow();
		}
		const request = vi.fn<typeof fetch>();
		await expect(readFollowing(demoDid, AbortSignal.abort(), request)).rejects.toThrow();
		expect(request).not.toHaveBeenCalled();
	});
});
