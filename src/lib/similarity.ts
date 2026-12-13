import { parse, type Entry } from './query';

export type Encode = (text: string) => Float32Array;
export function terms(q: string) {
	const { filters, words } = parse(q);
	const hard = (word: string) => word.startsWith('-') || word.includes('"');
	return {
		constraints: [...filters.map((f) => f.raw), ...words.filter(hard)].join(' '),
		text: words.filter((w) => !hard(w)).join(' ')
	};
}

// One instance per open projection. Entry identity changes on every update;
// old vectors can be collected even when their URI is still in the archive.
export class Similarity {
	#vectors = new WeakMap<Entry, Float32Array>();
	#allocated = 0;
	constructor(private encode: Encode) {}
	vector(text?: string) {
		if (!text || !/[\p{L}\p{N}]/u.test(text)) return;
		try {
			const v = this.encode(text.slice(0, 4096));
			return v.some(Boolean) ? v : undefined;
		} catch {
			// An unsupported input must not take down keyword search.
			return;
		}
	}
	async rank(candidates: Entry[], seed: string, q: string, cancelled: () => boolean) {
		const target = this.vector(seed ? candidates.find((p) => p.uri === seed)?.body : terms(q).text);
		if (!target) return [];
		const ranked: { entry: Entry; score: number }[] = [];
		let start = performance.now();
		for (const entry of candidates) {
			if (performance.now() - start > 12) {
				await new Promise((resolve) => setTimeout(resolve, 0));
				if (cancelled()) return;
				start = performance.now();
			}
			if (entry.uri === seed || !entry.body) continue;
			let vector = this.#vectors.get(entry);
			if (!vector) {
				vector = this.vector(entry.body);
				if (!vector) continue;
				if (this.#allocated < 32768) {
					this.#vectors.set(entry, vector);
					this.#allocated++;
				}
			}
			let score = 0;
			for (let i = 0; i < target.length; i++) score += vector[i] * target[i];
			if (score > 0) ranked.push({ entry, score });
		}
		// Stable sort preserves Newest ties, including the URI tie-breaker.
		return ranked.sort((a, b) => b.score - a.score).map((hit) => hit.entry);
	}
}
