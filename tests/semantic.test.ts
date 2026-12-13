import { describe, expect, it } from 'vitest';
import { cases, corpus, viewer } from '../lab/semantic/corpus';
import { constraints, engine, fuse } from '../lab/semantic/search';
import { fold, predicate, search } from '../src/lib/query';

const docs = corpus();
const authors = new Map(docs.map(({ entry }) => [entry.author, entry.handle]));

describe('synthetic semantic lab', () => {
	it('has a unique, eligible target per case and zero shared words for paraphrases', () => {
		expect(new Set(docs.map((d) => d.text)).size).toBe(240);
		expect(new Set(cases.map((c) => c.target)).size).toBe(48);
		for (const c of cases) {
			const d = docs[c.target];
			expect(predicate(constraints(c.query).hard, viewer, authors)(d.entry), c.query).toBe(true);
			if (c.kind === 'paraphrase') {
				const words = fold(d.text).match(/[\p{L}\p{N}]+/gu);
				for (const word of c.query.split(' ')) expect(words).not.toContain(word);
			}
		}
	});
	it('matches strict default ordering and deduplicates by URI', async () => {
		const app = engine([...docs, docs[0]]);
		for (const q of ['', ...cases.map((c) => c.query)]) {
			const actual = await app.run('Strict', q);
			expect(actual.ranked.map((d) => d.entry.uri)).toEqual(
				search(
					docs.map((d) => d.entry),
					q,
					viewer,
					'Newest'
				).map((e) => e.uri)
			);
		}
	});
	it('drops only soft positives and keeps phrases, negatives and structured filters', async () => {
		const q = 'in:likes "night train" tickets -delays -"sold out" -from:tom';
		expect(constraints(q)).toEqual({
			hard: 'in:likes -from:tom "night train" -delays -"sold out"',
			text: 'night train tickets'
		});
		const app = engine(docs);
		for (const mode of app.available) {
			const { ranked } = await app.run(mode, q);
			expect(ranked.map((d) => d.id)).toEqual(mode === 'Strict' ? [160] : [160, 163, 5]);
		}
		const results = await app.run('BM25', 'provider:eurosky hiking -boots');
		expect(results.ranked.length).toBeGreaterThan(0);
		for (const d of results.ranked) {
			expect(d.entry.origins?.eurosky).toBeTruthy();
			expect(d.text).not.toContain('boots');
		}
	});
	it('combines lists without requiring lexical overlap or returning duplicates', () => {
		const [a, b, c] = docs;
		expect(fuse([a, b], [c, b])[0]).toBe(b);
		expect(new Set(fuse([a, b], [c, b]))).toEqual(new Set([a, b, c]));
	});
});
