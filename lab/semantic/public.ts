import type { Command, Reply } from './public.worker';

const el = (id: string) => document.getElementById(id)!;
const code = el('code') as HTMLInputElement;
const query = el('query') as HTMLInputElement;
const output = el('output');
const status = el('status');
const intro = el('intro').textContent;
const description = el('cost').textContent;
let worker: Worker | undefined;
let active: Command['action'] | undefined;
let ready = false;
let last = '';
function controls() {
	for (const b of document.querySelectorAll('button')) b.disabled = !!active;
	(el('cancel') as HTMLButtonElement).disabled = false;
	el('cancel').hidden = !active;
	code.disabled = query.disabled = !!active;
	el('potion').hidden = ready;
	el('search').textContent = ready ? 'Compare' : 'Search';
}
function lock() {
	worker?.terminate();
	worker = undefined;
	active = undefined;
	ready = false;
	last = query.value = code.value = '';
	el('unlock').hidden = false;
	el('lab').hidden = true;
	el('intro').textContent = intro;
	el('cost').textContent = description;
	status.textContent = '';
	output.replaceChildren();
	controls();
}
function results(rows: NonNullable<Reply['results']>) {
	status.textContent =
		rows[0]?.mode === 'Potion'
			? 'Similar posts with the same filters'
			: ready
				? 'Select a post to find similar posts.'
				: 'Newest first';
	for (const row of rows) {
		const article = document.createElement('article');
		const title = document.createElement('h2');
		title.textContent = row.mode;
		const info = document.createElement('small');
		info.textContent = `${row.ms.toFixed(1)} ms · ${row.total > 10 ? 'First 10 of ' : ''}${row.total} ${row.mode === 'Strict' ? 'matches' : 'eligible posts'}`;
		const list = document.createElement('ol');
		for (const item of row.items) {
			const li = document.createElement('li');
			const text = document.createElement(ready ? 'button' : 'p');
			text.textContent = item.text;
			if (ready) {
				text.title = 'Find similar posts';
				text.onclick = () => run({ action: 'search', query: last, similar: item.id });
			}
			const label = document.createElement('small');
			label.textContent = `@${item.handle} · ${new Date(item.date).toISOString().slice(0, 10)} · ${item.sources.join(', ')}`;
			li.append(text, label);
			list.append(li);
		}
		article.append(title, info, list);
		output.append(article);
	}
}
function run(command: Command) {
	if (active) return;
	if (!worker) {
		worker = new Worker(new URL('./public.worker.ts', import.meta.url), { type: 'module' });
		const current = worker;
		worker.onerror = () => {
			if (current === worker) {
				lock();
				status.textContent = 'Worker unavailable.';
			}
		};
		worker.onmessage = ({ data: r }: MessageEvent<Reply>) => {
			if (current !== worker || !active) return;
			if (r.status) {
				status.textContent = r.status;
				return;
			}
			if (r.error) {
				status.textContent =
					active === 'unlock'
						? 'Check the local code.'
						: 'Operation failed. Retry or lock to reset.';
			} else if (r.count) {
				el('unlock').hidden = true;
				el('lab').hidden = false;
				el('intro').textContent =
					`${r.count.toLocaleString()} public posts · Posts, likes and reposts`;
				status.textContent = 'Strict search ready.';
			} else if (r.ready) {
				ready = true;
				el('cost').textContent =
					`Potion · ${((r.bytes ?? 0) / 1e6).toFixed(1)} MB fetched · files ${r.download!.toFixed(0)} ms · setup ${r.setup!.toFixed(0)} ms · index ${r.index!.toFixed(0)} ms`;
				status.textContent = 'Ready to compare.';
			} else if (r.results) results(r.results);
			active = undefined;
			controls();
		};
	}
	active = command.action;
	controls();
	output.replaceChildren();
	status.textContent = 'Working…';
	worker.postMessage(command);
}
el('open').onclick = () => {
	const key = code.value.trim();
	code.value = '';
	run({ action: 'unlock', key });
};
el('search').onclick = () => {
	last = query.value.trim();
	run({ action: 'search', query: last });
};
code.onkeydown = (e) => {
	if (e.key === 'Enter') el('open').click();
};
query.onkeydown = (e) => {
	if (e.key === 'Enter' && !e.isComposing) el('search').click();
};
el('potion').onclick = () => run({ action: 'potion' });
el('cancel').onclick = el('lock').onclick = lock;
el('clear').onclick = async () => {
	lock();
	try {
		await caches.delete('semantic-demo-v1');
		status.textContent = 'Model files cleared.';
	} catch {
		status.textContent = 'Could not clear model files.';
	}
};
window.addEventListener('pagehide', lock);
document.addEventListener('visibilitychange', () => {
	if (document.hidden && active) lock();
});
lock();
