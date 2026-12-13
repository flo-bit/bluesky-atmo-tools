import { describe, it, expect } from 'vitest';
import { Collection } from '../src/lib/collection';
import { indexPost, orders } from '../src/lib/query';
import { demoDid, fixture } from '../src/lib/fixtures';
import type { Post } from '../src/lib/db';

// Expected matches and ranking derive directly from the seed, never the parser
// or production comparator. Ties deliberately span adjacent result pages.
const day = 86400000;
const origin = Date.UTC(2026, 0, 1);
function synthetic(i: number) {
	const createdAt = new Date(origin + (i % 9) * day).toISOString();
	const text = `${i % 2 ? 'São Paulo' : 'Lisbon'} ${i % 5 ? 'spring trip' : 'night train'} ${i % 3 ? '#maps' : '#trips'} @${i % 4 ? 'minah.example' : 'mina.example'}.`;
	const base = fixture(i % 7 === 0 ? 0 : 1);
	return {
		...base,
		uri: `${base.uri}/${String(i).padStart(6, '0')}`,
		author: {
			...base.author,
			handle: ['mina.example', 'minah.example', 'notmina.example', 'mina.example.net'][i % 4]
		},
		record: { text, createdAt, reply: i % 6 ? undefined : {}, langs: [i % 2 ? 'pt-BR' : 'en'] },
		likeCount: i % 11,
		repostCount: i % 3,
		replyCount: i % 13
	} as Post;
}
const ids = Array.from({ length: 1103 }, (_, i) => i);
const corpus = new Collection(demoDid);
const posts = ids.map(synthetic);
for (const i of ids.toReversed()) corpus.put(indexPost(posts[i]));
const cases: [string, (i: number) => boolean][] = [
	['', () => true],
	['sao lang:pt -#trips', (i) => i % 2 === 1 && i % 3 !== 0],
	['from:mina.example', (i) => i % 4 === 0],
	['from:mina.example from:minah.example -mentions:mina.example', (i) => i % 4 === 1],
	['mentions:mina.example -from:mina.example.net', (i) => i % 4 === 0],
	['from:mina -is:reply', (i) => (i % 4 === 0 || i % 4 === 3) && i % 6 !== 0],
	[
		'"night train" -Lisbon likes:3',
		(i) => i % 5 === 0 && i % 2 === 1 && i % 7 !== 0 && i % 11 >= 3
	],
	[
		'since:2026-01-03 until:2026-01-08 -"night train" reposts:1',
		(i) => i % 9 >= 2 && i % 9 < 7 && i % 5 !== 0 && i % 3 >= 1
	],
	['is:reply has:link domain:example.com', (i) => i % 6 === 0 && i % 7 === 0],
	['url:https://example.com/rail', (i) => i % 7 === 0]
];
describe('differential search and paging', () => {
	for (const [q, accept] of cases)
		it(`matches independent sets and orders: ${q || 'empty'}`, () => {
			for (const order of orders) {
				const score = (n: number) =>
					({
						Newest: n % 9,
						'Latest interaction': 0,
						Oldest: -(n % 9),
						'Most liked': n % 11,
						'Most reposted': n % 3,
						'Most replies': n % 13
					})[order];
				const expected = ids
					.filter(accept)
					.sort(
						(a, b) =>
							score(b) - score(a) || (b % 9) - (a % 9) || posts[a].uri.localeCompare(posts[b].uri)
					);
				const actual = corpus.find(q, order);
				expect(actual.map((e) => Number(e.uri.slice(-6)))).toEqual(expected);
				for (let offset = 0; offset < actual.length; offset += 25)
					expect(corpus.find(q, order).slice(offset, offset + 25)).toEqual(
						actual.slice(offset, offset + 25)
					);
			}
		});
	it('indexes facet-only mentions by DID, self or locally known handle, quote text and media alt', () => {
		const index = new Collection(demoDid);
		const author = fixture(0).author;
		const post = {
			...fixture(2),
			record: {
				text: 'Hello friends',
				facets: [
					{
						features: [
							{ $type: 'app.bsky.richtext.facet#mention', did: author.did },
							{ $type: 'app.bsky.richtext.facet#mention', did: demoDid }
						]
					}
				]
			},
			embed: {
				$type: 'app.bsky.embed.recordWithMedia#view',
				media: fixture(2).embed,
				record: {
					record: { $type: 'app.bsky.embed.record#viewRecord', author, value: { text: '雪の中' } }
				}
			}
		} as unknown as Post;
		index.put(indexPost(post));
		index.put(indexPost(fixture(0)));
		for (const q of [
			`mentions:${author.did}`,
			'mentions:me',
			`mentions:${author.handle}`,
			'has:image has:quote 雪 river'
		])
			expect(index.find(q, 'Newest').map((e) => e.uri)).toEqual([post.uri]);
		expect(index.find('mentions:mi', 'Newest')).toEqual([]);
	});
	it('invalidates cached windows and total counts when counters or text change', () => {
		const index = new Collection(demoDid);
		const p = fixture(1);
		index.put(indexPost(p));
		index.put(indexPost(fixture(0)));
		expect(index.find('likes:80', 'Most liked')).toHaveLength(1);
		index.put(indexPost({ ...p, likeCount: 500, record: { text: 'Updated' } } as Post));
		expect(index.find('likes:80', 'Most liked').map((p) => p.uri)).toEqual([p.uri, fixture(0).uri]);
		expect(index.find('coffee', 'Newest')).toHaveLength(0);
	});
});
