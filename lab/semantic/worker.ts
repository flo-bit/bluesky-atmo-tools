import { cases, corpus } from './corpus';
import { engine, type Mode } from './search';
import type { Embed } from './models';

export type Action = 'search' | 'bench' | 'scale' | 'potion' | 'mini' | 'full';
export type Request = { action: Action; query: string; similar?: number };
export type Sample = {
	mode: Mode;
	target: number;
	rank: number;
	candidate: boolean;
	ms: number;
	coldMs: number;
	warm?: number;
	top?: number;
};
export type Result = { mode: Mode; ms: number; coldMs: number; ids: number[]; warm?: number };
export type Stats = {
	model: string;
	files: number;
	downloaded: number;
	bytes: number;
	setup: number;
	index?: number;
};
export type Response = {
	done?: boolean;
	status?: string;
	stats?: Stats;
	results?: Result[];
	samples?: Sample[];
	error?: boolean;
	scale?: boolean;
};
const send = (event: Response) => postMessage(event);
const status = (status: string) => send({ status });
const docs = corpus();
const search = engine(docs);
let potion: Embed, mini: Embed;
async function benchmark(scale: boolean) {
	const data = scale ? corpus(true) : docs;
	const start = performance.now();
	const index = scale ? engine(data) : search;
	if (scale) {
		const lexical = performance.now() - start;
		send({
			stats: { model: '10k lexical', files: 0, setup: 0, bytes: 0, downloaded: 0, index: lexical }
		});
		if (potion) {
			const begin = performance.now();
			await index.enable('Potion', potion, (n) => status(`Embedding ${n} / ${data.length}`));
			send({
				stats: {
					model: '10k Potion',
					files: 0,
					setup: 0,
					bytes: 0,
					downloaded: 0,
					index: performance.now() - begin
				}
			});
		}
	}
	const samples: Sample[] = [];
	for (const c of cases) {
		status(`Testing ${samples.length / index.available.length + 1} / ${cases.length} memories…`);
		for (const mode of index.available) {
			const { ranked, candidates, cache, ms, coldMs } = await index.run(mode, c.query);
			const warm = cache ? (await index.run(mode, c.query, undefined, cache)).ms : undefined;
			samples.push({
				mode,
				target: c.target,
				rank: ranked.findIndex((d) => d.id === c.target) + 1,
				candidate: candidates.some((d) => d.id === c.target),
				ms,
				coldMs,
				warm,
				top: ranked[0]?.id
			});
		}
	}
	send({ samples, scale, done: true });
}
async function handle({ action, query, similar }: Request) {
	if (action === 'bench' || action === 'scale') return benchmark(action === 'scale');
	if (action === 'search') {
		const results: Result[] = [];
		for (const mode of search.available) {
			status(`Searching with ${mode}…`);
			const { ranked, ms, coldMs, cache } = await search.run(mode, query, similar);
			const warm = cache ? (await search.run(mode, query, similar, cache)).ms : undefined;
			results.push({ mode, ms, coldMs, warm, ids: ranked.slice(0, 10).map((d) => d.id) });
		}
		send({ results, done: true });
		return;
	}
	const progress = (n: number) => status(`Embedding ${n} / ${docs.length}`);
	if (action === 'full') {
		const start = performance.now();
		await search.enable('MiniLM', mini, progress);
		send({
			stats: {
				model: 'Full MiniLM',
				index: performance.now() - start,
				files: 0,
				downloaded: 0,
				setup: 0,
				bytes: 0
			},
			done: true
		});
		return;
	}
	const { load } = await import('./models');
	const { embed, stats } = await load(action, status);
	const start = performance.now();
	if (action === 'potion') {
		potion = embed;
		await search.enable('Potion', embed, progress);
	} else {
		mini = embed;
		await search.enable('Rerank', embed, progress);
	}
	send({
		stats: { ...stats, index: action === 'potion' ? performance.now() - start : undefined },
		done: true
	});
}
onmessage = (event: MessageEvent<Request>) => {
	handle(event.data).catch(() => send({ error: true, done: true }));
};
