import { test, expect } from '@playwright/test';
import { date, did, pds, rev, snapshot } from './snapshot';

// A fresh context, no app session, local modules and intercepted public endpoints only.
test('bulk worker and listRecords import the same synthetic public history', async ({
	page,
	baseURL
}) => {
	const size = Number(process.env.SYNC_SIZE ?? 301);
	const latency = Number(process.env.SYNC_MS ?? 0);
	test.setTimeout(240_000);
	const { star, head } = await snapshot(size, true);
	const requests: string[] = [];
	await page.context().route('**/*', async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin === baseURL)
			return url.pathname === '/benchmark'
				? route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
				: route.continue();
		if (url.origin !== pds && url.origin !== 'https://hubble.microcosm.blue') return route.abort();
		const headers = await request.allHeaders();
		for (const name of ['authorization', 'dpop', 'cookie', 'referer'])
			expect(headers[name]).toBeUndefined();
		expect([...url.searchParams]).toEqual(
			url.origin !== pds && url.pathname.endsWith('.getRepo')
				? [
						['did', did],
						['accept', 'star-lite']
					]
				: [['did', did]]
		);
		requests.push(url.pathname);
		if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
		const cors = { 'access-control-allow-origin': '*' };
		if (url.pathname.endsWith('.getRepo')) return route.fulfill({ body: star, headers: cors });
		return route.fulfill({
			json: url.origin === pds ? head : { did, rev, active: true },
			headers: cors
		});
	});
	await page.goto('/benchmark?query=private#hidden');
	for (const bulk of [false, true]) {
		const report = await page.evaluate(
			async ({ did, pds, size, latency, date, bulk }) => {
				const load = (name: string) => import(`/src/lib/${name}.ts`);
				const [{ Archive }, { sync }, { bootstrap }] = await Promise.all(
					['db', 'sync', 'bootstrap'].map(load)
				);
				const db = new Archive(did);
				const signal = new AbortController().signal;
				let enumeration = 0,
					hydration = 0,
					first = 0,
					passes = 0;
				const wait = () =>
					latency ? new Promise((resolve) => setTimeout(resolve, latency)) : Promise.resolve();
				const client = {
					get: async (
						_: string,
						{ params }: { params: { collection: string; cursor?: string } }
					) => {
						enumeration++;
						await wait();
						const offset = Number(params.cursor ?? 0);
						const records = Array.from({ length: Math.min(100, size - offset) }, (_, j) => {
							const key = String(size - offset - j - 1).padStart(13, '0');
							return {
								uri: `at://${did}/${params.collection}/${key}`,
								value: {
									createdAt: date,
									subject: {
										uri: `at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/app.bsky.feed.post/${key}`
									}
								}
							};
						});
						return {
							ok: true,
							data: { records, cursor: offset + 100 < size ? String(offset + 100) : undefined }
						};
					}
				};
				const api = {
					get: async (_: string, { params }: { params: { uris: string[] } }) => {
						hydration++;
						await wait();
						return {
							ok: true,
							data: {
								posts: params.uris.map((uri) => ({
									uri,
									author: { did: uri.split('/')[2], handle: 'author.test' },
									record: { text: `Coffee on a train ${uri}`, createdAt: date },
									indexedAt: date,
									replyCount: 0,
									likeCount: 7,
									repostCount: 2
								}))
							}
						};
					}
				};
				const start = performance.now();
				const ctx = {
					db,
					signal,
					bootstrap: bulk ? bootstrap(did, pds) : undefined,
					changed: (posts: unknown[]) => {
						if (posts.length && !first) first = performance.now() - start;
					}
				};
				try {
					for (const source of ['likes', 'posts', 'reposts']) {
						let continuation = false;
						do {
							passes++;
							continuation =
								(await sync({ ...ctx, continuation }, source, did, client, api)) === 'paused';
						} while (continuation);
					}
					const ms = performance.now() - start;
					const count = await db.posts.count();
					const overlaps = await db.posts
						.where('sources')
						.equals('reposts')
						.and((p: { sources: string[] }) => p.sources.includes('likes'))
						.count();
					return {
						bulk,
						enumeration,
						hydration,
						passes,
						first,
						ms,
						count,
						overlaps,
						recordsPerSec: Math.round((3000 * size) / ms)
					};
				} finally {
					await db.delete();
				}
			},
			{ did, pds, size, latency, date, bulk }
		);
		console.log({ ...report, archiveRequests: requests.length, bytes: bulk ? star.length : 0 });
		expect(report.count).toBe(2 * size);
		expect(report.overlaps).toBe(size);
		expect(report.hydration).toBe(3 * Math.ceil(size / 25));
		expect(report.enumeration).toBe(
			bulk ? report.passes : report.passes + 3 * (Math.ceil(size / 100) - 1)
		);
		expect(requests).toHaveLength(bulk ? 3 : 0);
	}
});
