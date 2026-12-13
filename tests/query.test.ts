import { describe, expect, it } from 'vitest';
import { fixture, demoDid } from '../src/lib/fixtures';
import { parse, indexPost, search, type Order } from '../src/lib/query';
const entries = Array.from({ length: 13 }, (_, i) => indexPost(fixture(i)));
const find = (q: string, order: Order = 'Newest') =>
	search(entries, q, demoDid, order).map((p) => entries.indexOf(p));

describe('local search', () => {
	it('keeps quoted operators literal and excludes phrases', () => {
		expect(parse('"from:me" since:2026-02-29 from:mina').words).toEqual([
			'"from:me"',
			'since:2026-02-29'
		]);
		expect(find('"night train" -"pressed fern"')).toEqual([0, 10]);
		expect(find('cafe from:me')).toEqual([10]);
	});
	it('unions authors, intersects fields and subtracts exclusions', () => {
		expect(find('from:@mina from:me -from:me -has:link')).toEqual([6, 12]);
		expect(find('mentions:@june is:reply lang:en')).toEqual([7]);
		expect(find('tag:#travel has:video')).toEqual([9]);
		expect(find('has:image river')).toEqual([2]);
		expect(find('Portugal domain:example.com')).toEqual([0]);
		expect(find('domain:ample.com')).toEqual([]);
	});
	it('includes since, excludes until and sorts after filtering', () => {
		expect(find('since:2026-11-17 until:2026-11-26')).toEqual([1]);
		expect(find('likes:80 reposts:5 replies:4 -is:reply', 'Most liked')).toEqual([5, 2, 8, 6, 12]);
		expect(find('train', 'Oldest')).toEqual([10, 6, 4, 0]);
	});
	it('does not drop filtered hits beyond a candidate cap', () => {
		const hits = search(
			[...Array(5100).fill(entries[0]), entries[10]],
			'train from:me',
			demoDid,
			'Newest'
		);
		expect(hits).toEqual([entries[10]]);
	});
});
