import { describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { once } from 'node:events';
import type { Post } from '../src/lib/db';
import { preview } from '../lab/semantic/local';
import { project, subjects } from '../lab/semantic/public-import';
import { engine } from '../lab/semantic/search';

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const uri = (i: number) => `at://${did}/app.bsky.feed.post/${i}`;
const post = (i: number, text = 'garden') =>
	({
		uri: uri(i),
		author: { did, handle: 'bird.example' },
		record: { text, createdAt: '2026-01-01T00:00:00Z', reply: {} }
	}) as unknown as Post;
const like = (i: number, date = '2026-02-01') => ({
	uri: `at://${did}/app.bsky.feed.like/${i}`,
	value: { createdAt: date, subject: { uri: uri(i) } }
});

describe('public-only snapshot', () => {
	it('deduplicates memberships and dates, excludes unavailable, unrelated, covered and empty posts', async () => {
		const { members, invalid } = subjects({
			posts: [{ uri: uri(1), value: {} }],
			likes: [
				like(1),
				like(1, '2025-01-01'),
				like(2),
				like(3),
				like(4),
				{ ...like(5), value: { subject: { uri: 'invalid' } } }
			],
			reposts: [like(1)]
		});
		expect(invalid).toBe(1);
		const result = project([...members.keys()], members, [
			post(1),
			post(1),
			{ ...post(2), labels: [{ val: '!no-unauthenticated' }] as Post['labels'] },
			post(3, ''),
			post(5)
		]);
		expect(result).toMatchObject({ moderated: 1, empty: 1, missing: 1 });
		expect(result.docs).toHaveLength(1);
		expect(result.docs[0].entry.sources).toEqual(['posts', 'likes', 'reposts']);
		const index = engine(result.docs, did, true);
		expect(index.available).toEqual(['Strict']);
		expect(
			(await index.run('Strict', 'in:likes acted:2026-01-30 from:me is:reply garden')).ranked
		).toHaveLength(1);
		for (const q of ['in:replies', 'in:bookmarks', 'provider:bluesky', 'from:other'])
			expect((await index.run('Strict', q)).ranked).toHaveLength(0);
	});
	it('requires the loopback host, same-origin POST and local code; never serves files or CORS', async () => {
		const server = preview(58440, 'test-only', Buffer.from('fixture'), new Map([['/', 'page']]));
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const addr = server.address();
		if (!addr || typeof addr === 'string') throw Error();
		const host = '127.0.0.1:58440';
		function send(headers: Record<string, string> = {}, method = 'POST', path = '/snapshot') {
			return new Promise<number | undefined>((resolve, reject) => {
				const req = request(
					{
						host: '127.0.0.1',
						port: typeof addr === 'object' && addr ? addr.port : 0,
						path,
						method,
						headers: {
							host,
							origin: `http://${host}`,
							'sec-fetch-site': 'same-origin',
							'x-lab-key': 'test-only',
							...headers
						}
					},
					(res) => {
						res.resume();
						expect(res.headers['access-control-allow-origin']).toBeUndefined();
						expect(res.headers['cache-control']).toBe('no-store');
						expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
						resolve(res.statusCode);
					}
				);
				req.on('error', reject);
				req.end();
			});
		}
		try {
			expect(await send()).toBe(200);
			expect(await send({ origin: 'http://127.0.0.1:58441' })).toBe(403);
			expect(await send({ host: 'example.com' })).toBe(403);
			expect(await send({ 'sec-fetch-site': 'cross-site' })).toBe(403);
			expect(await send({ 'x-lab-key': 'wrong' })).toBe(403);
			expect(await send({}, 'OPTIONS')).toBe(403);
			expect(await send({}, 'GET')).toBe(403);
			expect(await send({}, 'GET', '/public.json')).toBe(403);
			expect(await send({}, 'GET', '/')).toBe(200);
		} finally {
			server.close();
		}
	});
});
