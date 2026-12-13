// Run from the package root. Build a throwaway production checkout so neither
// a test account nor fixture generation can end up in the deployed artifact.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const ref = process.env.REF || 'working';
const output = resolve(process.env.OUT || `/tmp/archive-${ref.replaceAll('/', '-')}.json`);
const sizes = (process.env.SIZES || '10000,50000').split(',').map(Number);
if (sizes.some((size) => !Number.isSafeInteger(size) || size < 200 || size % 2))
	throw Error('Use even SIZES of at least 200 posts');
const runs = Number(process.env.RUNS || 12);
const cold = Number(process.env.COLD || 3);
const mixed = process.env.MIXED === '1';
if (![runs, cold].every((n) => Number.isSafeInteger(n) && n > 0))
	throw Error('RUNS and COLD must be positive integers');
const dir = mkdtempSync(join(tmpdir(), 'archive-bench-'));
const did = 'did:plc:benchonlyaaaaaaaaaaaaaaa';
const server = createServer((req, res) => {
	const pathname = new URL(req.url, 'http://localhost').pathname;
	const file = resolve(dir, 'build', pathname === '/search' ? 'search.html' : '.' + pathname);
	if (pathname === '/seed') {
		res.end('<!doctype html><title>Seeding</title>');
		return;
	}
	if (file.startsWith(join(dir, 'build') + '/'))
		try {
			const mime = {
				js: 'text/javascript',
				css: 'text/css',
				html: 'text/html',
				woff2: 'font/woff2',
				svg: 'image/svg+xml',
				png: 'image/png'
			}[file.split('.').at(-1)];
			const bytes = readFileSync(file);
			res.setHeader('content-type', mime || 'application/octet-stream');
			res.end(bytes);
			return;
		} catch {
			/* Not an asset */
		}
	res.writeHead(404);
	res.end();
});
function build() {
	if (ref === 'working')
		for (const path of [
			'src',
			'static',
			'patches',
			'vite.config.ts',
			'package.json',
			'pnpm-lock.yaml',
			'pnpm-workspace.yaml',
			'tsconfig.json'
		])
			cpSync(path, join(dir, path), { recursive: true });
	else
		execFileSync('tar', ['-xf', '-', '-C', dir], {
			input: execFileSync('git', ['archive', ref], { maxBuffer: 32e6 })
		});
	writeFileSync(
		join(dir, 'src/lib/auth.ts'),
		`export const origin='http://127.0.0.1';export const auth={metadata:{},init:async()=>{},user:{subscribe(fn){fn({did:'${did}',client:null,permissions:{grantedScope:[]}});return ()=>{}}}};`
	);
	const path = join(dir, 'src/lib/Search.svelte');
	const ui = readFileSync(path, 'utf8').replace(
		"import('@svelte-atproto/oauth/bsky')",
		'Promise.resolve({getDetailedProfile:async()=>null})'
	);
	// This is an offline index benchmark. A synthetic account without a client
	// cannot finish an automatic network pass. Keep old revisions comparable.
	const readiness = ui.includes('library.watch(')
		? "library.opening || library.updating ? 'opening' : 'done'"
		: 'phase';
	writeFileSync(
		path,
		ui.replace('if (visible && online)', 'if (false)') +
			`\n<output hidden data-bench={result?.id} data-count={result?.count} data-total={result?.total} data-phase={${readiness}}></output>\n`
	);
	for (const args of [['install', '--offline', '--frozen-lockfile'], ['build']])
		execFileSync('pnpm', args, { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
}
async function seed({ size, did, mixed }) {
	const db = await new Promise((ok, fail) => {
		const req = indexedDB.open('atmo-' + did, 20);
		req.onupgradeneeded = () => {
			const posts = req.result.createObjectStore('posts', { keyPath: 'uri' });
			for (const field of [
				'sources',
				'savedAt',
				'fetchedAt',
				'likeCount',
				'replyCount',
				'repostCount'
			])
				posts.createIndex(field, field, { multiEntry: field === 'sources' });
			req.result.createObjectStore('meta', { keyPath: 'source' });
			req.result.createObjectStore('threadMeta', { keyPath: 'uri' });
		};
		req.onsuccess = () => ok(req.result);
		req.onerror = () => fail(req.error);
	});
	const start = performance.now();
	const topics = [
		'night train',
		'design systems',
		'mountain biking',
		'espresso',
		'cold brew',
		'painting',
		'music',
		'street art',
		'river walks',
		'coffee'
	];
	const places = [
		'Tokyo',
		'San Francisco',
		'Lisbon',
		'München',
		'Berlin',
		'New York',
		'Vienna',
		'São Paulo',
		'Oslo',
		'Paris',
		'京都'
	];
	const providers = ['news', 'letters', 'journal', 'books', 'music', 'events', 'map'];
	for (let offset = 0; offset < size; offset += 500) {
		await new Promise((ok, fail) => {
			const tx = db.transaction(mixed ? ['posts', 'meta'] : 'posts', 'readwrite');
			tx.oncomplete = () => ok();
			tx.onabort = () => fail(tx.error);
			const store = tx.objectStore('posts');
			for (let i = offset; i < Math.min(size, offset + 500); i++) {
				const person = (i * 701) % 2011;
				const id = 'did:plc:' + String(person).padStart(24, 'a');
				const uri = `at://${id}/app.bsky.feed.post/${String(i).padStart(13, '0')}`;
				const author = {
					did: id,
					handle: `reader${person}.example.com`,
					displayName: `${['Leo', 'Mina', 'Nina', 'Jun', 'Alex'][i % 5]} ${person}`,
					labels: []
				};
				const time = Date.UTC(2026, 10, 26) - Math.floor(i / 3) * 1300000;
				const createdAt = new Date(time).toISOString();
				const link = `https://${providers[i % 7]}.example.org/notes/${i}`;
				const text = `Notes on ${topics[i % 10]} in ${places[i % 11]} — ${i % 47 === 0 ? 'a very rare orchid' : 'one of the highlights of my trip'}!\nI finally finished this little project with @reader${(person + 1) % 2011}.example.com. ☕ #travel edition ${i}`;
				const byteStart = new TextEncoder().encode(text.split('@')[0]).length;
				const record = {
					$type: 'app.bsky.feed.post',
					text,
					createdAt,
					langs: ['en'],
					facets: [
						{
							index: { byteStart, byteEnd: byteStart + text.split('@')[1].split(' ')[0].length },
							features: [
								{
									$type: 'app.bsky.richtext.facet#mention',
									did: 'did:plc:' + String((person + 1) % 2011).padStart(24, 'a')
								}
							]
						}
					]
				};
				const sources = [mixed && i % 3 === 0 ? 'posts' : 'likes'];
				if (i % 2 === 0) sources.push('reposts');
				if (i % 5 === 0) sources.push('bookmarks');
				if (i % 4 === 0) {
					sources.push('replies');
					const parent = { uri: `at://${did}/app.bsky.feed.post/root${i}`, cid: 'bafyreply' };
					record.reply = { parent, root: parent };
				}
				let embed;
				if (i % 7 === 1)
					embed = {
						$type: 'app.bsky.embed.external#view',
						external: {
							uri: link,
							title: `A travel guide to ${places[i % 11]}`,
							description:
								'Spend a weekend in the city, explore the old town, then head out into the surrounding countryside.'
						}
					};
				if (i % 7 === 2)
					embed = {
						$type: 'app.bsky.embed.images#view',
						images: [
							{
								thumb: '/map.svg',
								fullsize: '/map.svg',
								alt: 'City map by the river',
								aspectRatio: { width: 720, height: 280 }
							}
						]
					};
				if (i % 7 === 3)
					embed = {
						$type: 'app.bsky.embed.record#view',
						record: {
							$type: 'app.bsky.embed.record#viewRecord',
							author,
							uri: uri + 'q',
							cid: 'bafyquote',
							value: { text: 'A community guide to rail travel', createdAt },
							indexedAt: createdAt
						}
					};
				const row = {
					$type: 'app.bsky.feed.defs#postView',
					uri,
					cid: 'bafypost' + i,
					author,
					record,
					embed,
					indexedAt: createdAt,
					sources,
					savedAt: time,
					fetchedAt: time,
					likeCount: (i * 17) % 331,
					replyCount: i % 29,
					repostCount: i % 43
				};
				if (mixed) {
					row.activity = { likes: time + 86400000, reposts: time + 172800000 };
					if (i % 5 === 0)
						tx.objectStore('meta').put({
							source: `bookmark:${uri}`,
							origins: { bluesky: createdAt, eurosky: createdAt }
						});
					if (i % 10 === 0) {
						store.put({
							...row,
							uri: uri + 'private',
							sources: ['bookmarks'],
							activity: undefined
						});
						tx.objectStore('meta').put({
							source: `bookmark:${uri}private`,
							origins: { blacksky: createdAt }
						});
					}
				}
				store.put(row);
			}
		});
	}
	db.close();
	return performance.now() - start;
}
function observe() {
	window.bench = { long: [], first: 0, complete: 0 };
	new PerformanceObserver((list) => {
		for (const t of list.getEntries()) window.bench.long.push(t.duration);
	}).observe({ type: 'longtask', buffered: true });
	const observer = new MutationObserver(() => {
		const out = document.querySelector('[data-bench]');
		if (!out || !document.querySelector('article')) return;
		if (!window.bench.first) window.bench.first = performance.now();
		if (out.dataset.phase === 'done' && Number(out.dataset.count) === window.size) {
			window.bench.complete = performance.now();
			observer.disconnect();
		}
	});
	observer.observe(document, { subtree: true, childList: true, attributes: true });
}
async function exercise({ size, runs, mixed }) {
	const results = {};
	const input = document.querySelector('input[aria-label=Search]');
	const state = () => document.querySelector('output[hidden]')?.dataset;
	const frame = () => new Promise((ok) => requestAnimationFrame(ok));
	const type = (q) => {
		input.value = q;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	};
	const measure = async (label, action, n = size, expected = 25) => {
		const before = state().bench;
		const start = performance.now();
		await action();
		for (;;) {
			await frame();
			const now = state();
			if (
				now?.bench &&
				now.bench !== before &&
				+now.count === n &&
				now.phase === 'done' &&
				document.querySelectorAll('article').length === Math.min(expected, +now.total)
			)
				break;
			if (performance.now() - start > 60000) throw Error(`${label}: ${JSON.stringify(now)}`);
		}
		if (label) (results[label] ??= []).push(performance.now() - start);
		return +state().total;
	};
	for (let i = -2; i < runs; i++) {
		const run = async (name, action) => {
			const total = await measure(i < 0 ? null : name, action);
			// Analytical counts for this seed, independent of production search.
			const expected = {
				typical: Math.floor((size + 30) / 110),
				selective: Math.floor((size + 46) / 329),
				broad: size - Math.ceil(size / 47),
				noHits: 0,
				empty: size,
				sort: size
			};
			if (total !== expected[name])
				throw Error(`${name}: got ${total}, expected ${expected[name]}`);
		};
		await run('typical', () => type('coffee Lisbon'));
		await run('selective', () => type('"rare orchid" has:image'));
		await run('broad', () => type('trip'));
		await run('noHits', () => type('a-nonexistent-phrase'));
		await run('empty', () => type(''));
		const sort = async (value) => {
			const el = document.querySelector('.summary select');
			el.value = value;
			el.dispatchEvent(new Event('change', { bubbles: true }));
		};
		await run('sort', () => sort('Most liked'));
		await measure(null, () => sort('Newest'));
	}
	const stale = [];
	for (let i = 0; i < 5; i++) {
		for (const step of ['t', 'tr', 'tri', 'trip', 'cof', 'coffee']) {
			type(step);
			await new Promise((ok) => setTimeout(ok, 12));
		}
		const count = await measure('burst', () => type('coffee Lisbon'));
		await new Promise((ok) => setTimeout(ok, 100));
		if (
			+state().total !== count ||
			count !== Math.floor((size + 30) / 110) ||
			Array.from(document.querySelectorAll('article')).some(
				(el) => !el.innerText.includes('coffee in Lisbon')
			)
		)
			stale.push(i);
		await measure(null, () => type(''));
	}
	for (let limit = 50; limit <= 200; limit += 25)
		await measure(
			'more',
			() =>
				Array.from(document.querySelectorAll('button'))
					.find((b) => b.textContent.includes('Show more'))
					.click(),
			size,
			limit
		);
	for (let i = 0; i < 3; i++) {
		if (document.querySelector('nav')) {
			await measure(
				'switchHalf',
				() => document.querySelectorAll('nav button')[3].click(),
				size / 2
			);
			await measure('switchBack', () => document.querySelectorAll('nav button')[0].click());
		} else {
			if ((await measure('switchHalf', () => type('in:reposts'), size / 2)) !== size / 2)
				throw Error('reposts');
			const union = mixed ? size - Math.floor((size + 2) / 6) : size;
			if ((await measure('union', () => type('in:reposts in:likes'), union)) !== union)
				throw Error('union');
			await measure('switchBack', () => type(''));
		}
	}
	if (mixed) {
		const union = size - Math.ceil(size / 3) + Math.ceil(size / 15) + Math.ceil(size / 10);
		for (let i = 0; i < 4; i++) {
			if (
				(await measure(
					i ? 'privateWarm' : 'privateFirst',
					() => type('in:likes in:bookmarks'),
					union
				)) !== union
			)
				throw Error('private union');
			if (
				(await measure('provider', () => type('provider:blacksky'), Math.ceil(size / 10))) !==
				Math.ceil(size / 10)
			)
				throw Error('provider count');
			await measure('publicAgain', () => type(''));
		}
	}
	return { results, stale, long: window.bench.long };
}
function summarize(times) {
	const t = times.toSorted((a, b) => a - b);
	return [0.5, 0.95].map((p) => Math.round(t[Math.ceil(t.length * p) - 1] * 10) / 10);
}
let browser;
try {
	build();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const url = `http://127.0.0.1:${server.address().port}`;
	browser = await chromium.launch({ args: ['--enable-precise-memory-info'] });
	const report = {
		ref,
		mixed,
		cpu: cpus()[0].model,
		chrome: browser.version(),
		runs,
		cold,
		measurements: []
	};
	for (const size of sizes) {
		const context = await browser.newContext({
			viewport: { width: 1366, height: 900 },
			locale: 'en-US'
		});
		await context.route('**/*', (route) =>
			route.request().url().startsWith(url) ? route.continue() : route.abort()
		);
		const page = await context.newPage();
		page.on('pageerror', (err) => console.error(err.message));
		await page.goto(url + '/seed');
		const seedMs = await page.evaluate(seed, { size, did, mixed });
		await page.addInitScript(`window.size=${size};(${observe.toString()})();`);
		const reopens = [];
		for (let i = 0; i < cold; i++) {
			await page.goto(url + '/search');
			await page.waitForFunction(() => window.bench.complete, null, { timeout: 120000 });
			reopens.push(
				await page.evaluate(() => ({ ...window.bench, heap: performance.memory.usedJSHeapSize }))
			);
			console.log('Reopen', size, reopens.at(-1));
		}
		const { results, stale, long } = await page.evaluate(exercise, { size, runs, mixed });
		const stats = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, summarize(v)]));
		console.log(size, 'p50/p95 ms', stats, 'stale bursts', stale);
		report.measurements.push({ size, seedMs, reopens, stats, results, stale, long });
		writeFileSync(output, JSON.stringify(report, null, 2));
		if (stale.length) throw Error(`Stale burst results: ${stale.join(', ')}`);
		await context.close();
	}
	console.log(output);
} finally {
	await browser?.close();
	server.close();
	rmSync(dir, { recursive: true, force: true });
}
