import { engine, type Mode } from './search';
import type { Doc } from './corpus';

export type Command =
	| { action: 'unlock'; key: string }
	| { action: 'potion' }
	| { action: 'search'; query: string; similar?: number };
export type Reply = {
	status?: string;
	count?: number;
	ready?: boolean;
	error?: boolean;
	index?: number;
	download?: number;
	setup?: number;
	bytes?: number;
	results?: {
		mode: Mode;
		ms: number;
		total: number;
		items: { id: number; text: string; handle: string; date: number; sources: string[] }[];
	}[];
};
const send = (event: Reply) => postMessage(event);
let docs: Doc[] = [];
let search: ReturnType<typeof engine>;
async function run(command: Command) {
	if (command.action === 'unlock') {
		const response = await fetch('/snapshot', {
			method: 'POST',
			headers: { 'X-Lab-Key': command.key },
			credentials: 'omit',
			cache: 'no-store',
			redirect: 'error',
			referrerPolicy: 'no-referrer'
		});
		if (!response.ok) throw Error();
		const data = await response.json();
		if (!Array.isArray(data.docs) || !data.docs.length || data.docs.length > 12500) throw Error();
		docs = data.docs;
		search = engine(docs, data.viewer, true);
		send({ count: docs.length });
		return;
	}
	if (command.action === 'potion') {
		const { load } = await import('./models');
		const { embed, stats } = await load('potion', (status) => send({ status }));
		const start = performance.now();
		await search.enable('Potion', embed, (n) =>
			send({ status: `Embedding ${n} of ${docs.length}…` })
		);
		send({
			ready: true,
			index: performance.now() - start,
			bytes: stats.downloaded,
			download: stats.files,
			setup: stats.setup
		});
		return;
	}
	const results: Reply['results'] = [];
	for (const mode of search.available) {
		if (command.similar !== undefined && mode === 'Strict') continue;
		const { ranked, ms } = await search.run(mode, command.query, command.similar);
		results.push({
			mode,
			ms,
			total: ranked.length,
			items: ranked.slice(0, 10).map(({ id, text, entry }) => ({
				id,
				text,
				handle: entry.handle,
				date: entry.date,
				sources: entry.sources ?? []
			}))
		});
	}
	send({ results });
}
onmessage = (e: MessageEvent<Command>) => {
	run(e.data).catch(() => send({ error: true }));
};
