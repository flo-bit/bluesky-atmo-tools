import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { Response } from '../lab/semantic/worker';

test('isolated search and model comparison', async ({ page }, info) => {
	test.setTimeout(300000);
	const dir = process.env.SHOTS;
	const requests: string[] = [];
	page.on('request', (req) => {
		const url = new URL(req.url());
		if (url.hostname !== '127.0.0.1') {
			requests.push(url.hostname);
			expect(url.protocol).toBe('https:');
			expect(url.hostname).toMatch(/(^|\.)(huggingface\.co|hf\.co)$/);
			expect(req.headers().referer || '').toBe('');
		}
		expect(req.method()).toBe('GET');
		expect(decodeURIComponent(req.url())).not.toContain('labcanary');
	});
	await page.addInitScript(() => {
		const events: Response[] = [];
		Object.assign(window, {
			events,
			Worker: class extends Worker {
				constructor(url: URL, options: WorkerOptions) {
					super(url, options);
					this.addEventListener('message', (e) => events.push(e.data));
				}
			}
		});
	});
	await page.goto('/lab/semantic/');
	const click = async (id: string) => {
		await page.locator('#' + id).click();
		await expect(page.locator('#cancel')).toBeHidden({ timeout: 180000 });
		await expect(page.getByRole('status')).not.toContainText('failed');
	};
	const search = page.getByRole('searchbox');
	await search.fill('labcanary');
	await click('search');
	expect(page.url()).toMatch(/\/lab\/semantic\/$/);
	await search.fill('ceramic fox');
	await click('search');
	await expect(page.locator('article')).toHaveCount(2);
	await expect(page.locator('article').first()).toContainText('survived');
	await page.locator('li button').first().click();
	await expect(page.getByRole('status')).toContainText('Similar');
	await expect(page.locator('article')).toHaveCount(2);
	await expect(page.locator('li').first()).toBeVisible();
	await expect(page.locator('li').filter({ hasText: 'survived' })).toHaveCount(0);
	expect(requests).toEqual([]);
	await click('bench');
	await expect(page.locator('table').first()).toContainText('MRR');
	await expect(page.locator('body')).toHaveJSProperty(
		'scrollWidth',
		info.project.use.viewport!.width
	);
	if (!process.env.LAB_MODELS) return;
	await click('potion');
	await click('mini');
	await click('full');
	const fetched = requests.length;
	expect(fetched).toBeGreaterThanOrEqual(6);
	await search.fill('bicycle theft');
	await click('search');
	await expect(page.locator('article')).toHaveCount(6);
	if (dir) {
		if (info.project.name === 'phone')
			await page
				.locator('article')
				.nth(2)
				.evaluate((node) => node.scrollIntoView({ block: 'nearest', inline: 'start' }));
		await page.screenshot({ path: `${dir}/${info.project.name}-results.png` });
	}
	await search.fill('labcanary');
	await click('search');
	expect(page.url()).toMatch(/\/lab\/semantic\/$/);
	await search.fill('bicycle theft');
	if (info.project.name === 'desktop') {
		await click('bench');
		await expect(page.locator('table').first()).toContainText('MiniLM');
		if (dir) await page.screenshot({ path: `${dir}/benchmark.png`, fullPage: true });
		await click('scale');
		if (dir)
			await writeFile(
				`${dir}/metrics.json`,
				JSON.stringify(
					await page.evaluate(() =>
						(window as unknown as { events: Response[] }).events.filter((e) => e.stats || e.samples)
					),
					null,
					2
				)
			);
	}
	await page.reload();
	await click('potion');
	expect(requests.length).toBe(fetched);
	await click('clear');
	expect(await page.evaluate(() => caches.has('semantic-demo-v1'))).toBe(false);
});

test('blocked model loads and stop leave strict search available', async ({ page }) => {
	await page.route('https://huggingface.co/**', (route) => route.abort());
	await page.goto('/lab/semantic/');
	await page.locator('#potion').click();
	await expect(page.getByRole('status')).toContainText('failed');
	const gate = Promise.withResolvers<void>();
	await page.route('https://huggingface.co/**', async (route) => {
		await gate.promise;
		await route.abort();
	});
	await page.locator('#potion').click();
	await page.locator('#cancel').click();
	gate.resolve();
	await page.unrouteAll({ behavior: 'wait' });
	await page.getByRole('searchbox').fill('ceramic fox');
	await page.locator('#search').click();
	await expect(page.locator('article')).toHaveCount(2);
	await expect(page.locator('article').first()).toContainText('survived');
});
