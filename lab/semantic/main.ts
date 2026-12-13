import { cases, corpus } from './corpus';
import { modes, pool } from './search';
import type { Request, Response, Result, Sample, Stats } from './worker';

if (location.hostname !== '127.0.0.1' || !import.meta.env.DEV) throw Error('Loopback dev only');
const docs = corpus();
const byId = (id: string) => document.getElementById(id)!;
const button = (id: string) => byId(id) as HTMLButtonElement;
const query = byId('query') as HTMLInputElement;
const examples = byId('examples') as HTMLSelectElement;
const output = byId('output');
const status = byId('status');
const costs = new Map<string, string>();
const ms = (n: number) => `${n.toFixed(1)} ms`;
const percent = (n: number) => `${(100 * n).toFixed(1)}%`;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
	const node = document.createElement(tag);
	node.textContent = text;
	return node;
}
let worker: Worker | undefined;
let active: Request | undefined;
let stage = 0;
function controls() {
	byId('ready').textContent = [
		'Strict and BM25 ready',
		'4 modes ready, including hybrid',
		'5 modes ready, including rerank',
		'All 6 modes ready'
	][stage];
	for (const b of document.querySelectorAll('button')) b.disabled = !!active;
	button('cancel').disabled = false;
	button('cancel').hidden = !active;
	button('potion').disabled = !!active || stage !== 0;
	button('mini').disabled = !!active || stage !== 1;
	button('full').disabled = !!active || stage !== 2;
	examples.disabled = query.disabled = !!active;
}
function reset() {
	worker?.terminate();
	worker = undefined;
	active = undefined;
	stage = 0;
	costs.clear();
	byId('cost').textContent = '';
	output.replaceChildren();
	controls();
	status.textContent = 'Stopped. Reload models to use them again.';
}
function showCost(s: Stats) {
	const info = [s.model];
	if (s.bytes)
		info.push(
			`${s.downloaded ? `${(s.downloaded / 1e6).toFixed(1)} MB fetched` : 'Cache read'} in ${ms(s.files)}`,
			`setup ${ms(s.setup)}`
		);
	if (s.index !== undefined) info.push(`index ${ms(s.index)}`);
	costs.set(s.model, info.join(' · '));
	byId('cost').textContent = [...costs.values()].join('\n');
}
function results(rows: Result[], req: Request) {
	const target = cases.find((c) => c.query === req.query)?.target;
	status.textContent =
		req.similar === undefined
			? `Results for “${req.query}”${target === undefined ? '' : ' · Intended post highlighted'}`
			: `Similar to “${req.query}”`;
	const grid = el('div', '');
	grid.className = 'grid';
	for (const row of rows) {
		const column = el('article', '');
		column.append(
			el('h2', row.mode),
			el('small', row.warm === undefined ? ms(row.ms) : `${ms(row.ms)} cold · ${ms(row.warm)} warm`)
		);
		const list = el('ol', '');
		for (const id of row.ids) {
			const doc = docs[id];
			const li = el('li', '');
			if (id === target) li.className = 'target';
			const similar = el('button', doc.text);
			similar.title = 'Find similar posts';
			similar.onclick = () => run({ action: 'search', query: doc.text, similar: id });
			li.append(
				similar,
				el(
					'small',
					`@${doc.entry.handle.split('.')[0]} · ${new Date(doc.entry.date).toISOString().slice(0, 10)}`
				)
			);
			list.append(li);
		}
		column.append(row.ids.length ? list : el('p', 'No matches'));
		grid.append(column);
	}
	const phone = matchMedia('(max-width: 600px)').matches;
	if (phone && stage === 3) document.querySelector('details')!.open = false;
	output.replaceChildren(
		el('small', `${phone ? 'Swipe to compare. ' : ''}Select a post to find similar posts.`),
		grid
	);
}
function table(samples: Sample[], scale: boolean) {
	const wrap = el('div', '');
	wrap.className = 'scroll';
	const table = el('table', '');
	wrap.append(table);
	const header = table.createTHead().insertRow();
	for (const text of ['Mode', ...(scale ? [] : ['Hit@5', 'Hit@10', 'MRR']), 'p50 ms', 'p95 ms'])
		header.append(el('th', text));
	function add(name: string, rows: Sample[], times: number[]) {
		const n = rows.length;
		const hit = (k: number) => percent(rows.filter((s) => s.rank && s.rank <= k).length / n);
		const rr = rows.reduce((sum, s) => sum + (s.rank ? 1 / s.rank : 0), 0) / n;
		times.sort((a, b) => a - b);
		const p = (f: number) => times[Math.ceil(n * f) - 1].toFixed(1);
		const row = table.insertRow();
		for (const value of [
			name,
			...(scale || name.startsWith('↳')
				? scale
					? []
					: ['', '', '']
				: [hit(5), hit(10), rr.toFixed(3)]),
			p(0.5),
			p(0.95)
		])
			row.insertCell().textContent = value;
	}
	for (const mode of modes) {
		const rows = samples.filter((s) => s.mode === mode);
		if (!rows.length) continue;
		add(
			mode,
			rows,
			rows.map((r) => r.ms)
		);
		if (mode === 'Rerank') {
			add(
				'↳ Embed pool',
				rows,
				rows.map((r) => r.coldMs)
			);
			add(
				'↳ Warm',
				rows,
				rows.map((r) => r.warm!)
			);
			wrap.append(
				el(
					'p',
					`Hybrid candidate recall @${pool}: ${percent(rows.filter((s) => s.candidate).length / rows.length)}`
				)
			);
		}
	}
	return wrap;
}
function report(samples: Sample[], scale: boolean) {
	status.textContent = `${cases.length} memories · ${scale ? '10,000' : docs.length} synthetic posts · ${scale ? 'Speed only' : 'One target per query'}`;
	output.replaceChildren(table(samples, scale));
	if (scale) return;
	for (const kind of new Set(cases.map((c) => c.kind))) {
		const details = el('details', '');
		const group = cases.filter((c) => c.kind === kind);
		details.append(
			el('summary', `${kind} (${group.length})`),
			table(
				samples.filter((s) => group.some((c) => c.target === s.target)),
				false
			)
		);
		for (const c of group) {
			details.append(
				el('p', `${c.query} → ${docs[c.target].text}`),
				el(
					'small',
					samples
						.filter((s) => s.target === c.target)
						.map((s) => `${s.mode}: ${s.rank || 'miss'}`)
						.join(' · ')
				)
			);
		}
		output.append(details);
	}
}
function run(req: Request) {
	if (active) return;
	if (!worker) {
		worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
		const current = worker;
		worker.onerror = () => {
			if (current === worker) {
				reset();
				status.textContent = 'Worker failed. Try reloading.';
			}
		};
		worker.onmessage = ({ data: r }: MessageEvent<Response>) => {
			if (current !== worker || !active) return;
			if (r.status) status.textContent = r.status;
			if (r.stats) showCost(r.stats);
			if (!r.done) return;
			const last = active;
			active = undefined;
			if (r.error) {
				status.textContent = `${last.action} failed. Check network, cache space and WASM support. Retry or clear models.`;
			} else if (r.results) results(r.results, last);
			else if (r.samples) report(r.samples, !!r.scale);
			else {
				stage++;
				status.textContent = 'Ready. Compare a query or benchmark all loaded modes.';
			}
			controls();
		};
	}
	active = req;
	controls();
	output.replaceChildren();
	status.textContent = 'Starting…';
	worker.postMessage(req);
}
byId('intro').textContent =
	`${docs.length} fictional posts · ${cases.length} example memories · No account access`;
examples.add(new Option('Example memories', ''));
for (const c of cases) examples.add(new Option(`${c.kind}: ${c.query}`, c.query));
examples.onchange = () => {
	if (examples.value) query.value = examples.value;
};
query.oninput = () => {
	examples.value = '';
};
query.onkeydown = (e) => {
	if (e.key === 'Enter' && !e.isComposing) button('search').click();
};
for (const action of ['search', 'bench', 'scale', 'potion', 'mini', 'full'] as const)
	button(action).onclick = () =>
		run({ action, query: action === 'search' ? query.value.trim() : '' });
button('cancel').onclick = reset;
button('clear').onclick = async () => {
	reset();
	try {
		await caches.delete('semantic-demo-v1');
		status.textContent = 'Model files cleared.';
	} catch {
		status.textContent = 'Could not clear model files.';
	}
};
window.addEventListener('pagehide', reset);
document.addEventListener('visibilitychange', () => {
	if (document.hidden && active) reset();
});
controls();
