import { compare, fold, parse, predicate } from '../../src/lib/query';
import { viewer, type Doc } from './corpus';
import type { Embed } from './models';

export const modes = ['Strict', 'BM25', 'Potion', 'Hybrid', 'Rerank', 'MiniLM'] as const;
export type Mode = (typeof modes)[number];
export const pool = 12;
export type Index = Map<number, Float32Array>;
const tokens = (text: string) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const newest = compare('Newest');
const order = (a: Doc, b: Doc) => newest(a.entry, b.entry);

export function constraints(q: string) {
	const { words, filters } = parse(q);
	const negative = (w: string) => w.startsWith('-') && w.length > 1;
	return {
		hard: [
			...filters.map((f) => f.raw),
			...words.filter((w) => negative(w) || w.includes('"'))
		].join(' '),
		text: words
			.filter((w) => !negative(w))
			.map((w) => w.replaceAll('"', ''))
			.join(' ')
			.trim()
	};
}
function rank(scores: Map<Doc, number>) {
	return [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)! || order(a, b));
}
// Global corpus statistics, k1=1.2, b=0.75. No stemming or stop word list.
function bm25(docs: Doc[]) {
	const df = new Map<string, number>();
	let total = 0;
	const rows = new Map(
		docs.map((doc) => {
			const words = tokens(doc.entry.content);
			total += words.length;
			const tf = new Map<string, number>();
			for (const word of words) tf.set(word, (tf.get(word) ?? 0) + 1);
			for (const word of tf.keys()) df.set(word, (df.get(word) ?? 0) + 1);
			return [doc, { length: words.length, tf }];
		})
	);
	const avg = total / docs.length;
	return (eligible: Doc[], text: string) => {
		const terms = [...new Set(tokens(text))].map((word) => ({
			word,
			idf: Math.log((docs.length + 1) / ((df.get(word) ?? 0) + 0.5))
		}));
		const scores = new Map<Doc, number>();
		for (const doc of eligible) {
			const { length, tf } = rows.get(doc)!;
			let score = 0;
			for (const { word, idf } of terms) {
				const count = tf.get(word) ?? 0;
				score += (idf * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * length) / avg));
			}
			if (score > 0) scores.set(doc, score);
		}
		return rank(scores);
	};
}
export function fuse(...lists: Doc[][]) {
	const scores = new Map<Doc, number>();
	for (const list of lists)
		list
			.slice(0, 50)
			.forEach((doc, i) => scores.set(doc, (scores.get(doc) ?? 0) + 1 / (20 + i + 1)));
	return rank(scores);
}
function nearest(docs: Doc[], index: Index, q: Float32Array) {
	const scores = new Map<Doc, number>();
	for (const doc of docs) {
		const v = index.get(doc.id)!;
		let sum = 0;
		for (let j = 0; j < v.length; j++) sum += q[j] * v[j];
		scores.set(doc, sum);
	}
	return rank(scores);
}
export async function build(docs: Doc[], embed: Embed, progress?: (n: number) => void) {
	const index: Index = new Map();
	for (const doc of docs) {
		index.set(doc.id, await embed(doc.text));
		if (index.size % 100 === 0) progress?.(index.size);
	}
	return index;
}
export function engine(input: Doc[], account = viewer, compareOnly = false) {
	const docs = [...new Map(input.map((d) => [d.entry.uri, d])).values()].sort(order);
	const authors = new Map(docs.map((d) => [d.entry.author, d.entry.handle]));
	const lexical = compareOnly ? undefined : bm25(docs);
	const available: Mode[] = compareOnly ? ['Strict'] : ['Strict', 'BM25'];
	let potion: Embed, mini: Embed, fast: Index, full: Index;
	async function enable(
		mode: 'Potion' | 'Rerank' | 'MiniLM',
		embed: Embed,
		progress: (n: number) => void
	) {
		if (mode === 'Potion') {
			potion = embed;
			fast = await build(docs, potion, progress);
			available.push('Potion');
			if (!compareOnly) available.push('Hybrid');
		}
		if (mode === 'Rerank') {
			mini = embed;
			available.push(mode);
		}
		if (mode === 'MiniLM') {
			full = await build(docs, mini, progress);
			available.push(mode);
		}
	}
	async function run(mode: Mode, query: string, similar?: number, warm?: Index) {
		const start = performance.now();
		const { hard, text } = constraints(query);
		const source =
			!compareOnly || similar === undefined ? undefined : docs.find((d) => d.id === similar);
		const accepts = predicate(mode === 'Strict' && !source ? query : hard, account, authors);
		const eligible = docs.filter((d) => d.id !== similar && accepts(d.entry));
		let ranked = eligible,
			candidates: Doc[] = [],
			coldMs = 0;
		let cache = warm;
		if (source && compareOnly) {
			// Use the original vector, never reinterpret post text as operators.
			ranked = mode === 'Potion' ? nearest(eligible, fast, fast.get(source.id)!) : [];
		} else if (mode !== 'Strict' && text) {
			if (mode === 'BM25') ranked = lexical!(eligible, text);
			else if (mode === 'MiniLM') ranked = nearest(eligible, full, await mini(text));
			else {
				ranked = nearest(eligible, fast, await potion(text));
				if (mode !== 'Potion') ranked = fuse(lexical!(eligible, text), ranked);
				if (mode === 'Rerank') {
					candidates = ranked.slice(0, pool);
					const q = await mini(text);
					// Never borrow the full index. Warm measurements reuse exactly this query's candidates.
					if (!cache) {
						const before = performance.now();
						cache = await build(candidates, mini);
						coldMs = performance.now() - before;
					}
					ranked = nearest(candidates, cache, q);
				}
			}
		}
		return { ranked, candidates, cache, coldMs, ms: performance.now() - start };
	}
	return { available, enable, run };
}
