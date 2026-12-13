import { test, expect, type Page } from '@playwright/test';

const setting = (page: Page) => page.getByRole('checkbox', { name: 'Semantic search' });
const settings = (page: Page) => page.getByRole('button', { name: 'Account and storage' });
const similar = (page: Page) => page.getByRole('button', { name: 'Find similar posts' });
const fallback = (page: Page) => page.getByRole('button', { name: 'Try semantic search' });
const back = (page: Page) => page.getByRole('button', { name: 'Back to exact search' });
const input = (page: Page) => page.getByRole('combobox', { name: 'Search', exact: true });
async function shot(page: Page, name: string) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	if (process.env.SHOTS)
		await page.screenshot({
			path: `${process.env.SHOTS}/${test.info().project.name}-${name}.png`,
			animations: 'disabled'
		});
}

test('off by default; corrupt model and offline retry leave keyword search intact', async ({
	page
}) => {
	let attempts = 0;
	await page.route('https://huggingface.co/**', (route) => {
		attempts++;
		return attempts === 1
			? route.fulfill({ body: 'invalid', headers: { 'Access-Control-Allow-Origin': '*' } })
			: route.abort();
	});
	await page.goto('/search?demo#q=coffee');
	await expect(page.locator('article')).toHaveCount(2);
	await expect(similar(page)).toHaveCount(0);
	await settings(page).click();
	await expect(setting(page)).not.toBeChecked();
	expect(attempts).toBe(0);
	await setting(page).check();
	await page.getByRole('button', { name: 'Retry download' }).click();
	await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
	expect(attempts).toBe(2);
	await page.reload();
	await settings(page).click();
	await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
	expect(attempts).toBe(2);
	await setting(page).uncheck();
	await expect(page.locator('article')).toHaveCount(2);
});

test('opt in, rank, return, isolate private seeds and reuse verified cache', async ({ page }) => {
	test.skip(process.env.POTION_MODEL !== '1', 'Requires a 31 MB model download');
	test.setTimeout(180000);
	const requests: string[] = [];
	page.on('request', (req) => {
		if (!req.url().startsWith('http://127.0.0.1:')) requests.push(req.url());
	});
	await page.goto('/search?demo');
	await expect(page.locator('article')).toHaveCount(14);
	await settings(page).click();
	await shot(page, 'settings');
	expect(requests).toEqual([]);
	await setting(page).press('Space');
	await expect(page.getByText(/Runs on your device. Ready/)).toBeVisible({ timeout: 130000 });
	expect(
		requests.filter((url) =>
			url.startsWith('https://huggingface.co/minishlab/potion-base-8M/resolve/')
		)
	).toHaveLength(3);
	requests.length = 0;
	await settings(page).click();
	await input(page).fill('railway vacation');
	await input(page).press('Enter');
	await expect(fallback(page)).toBeVisible();
	await shot(page, 'fallback');
	await fallback(page).click();
	await expect(similar(page).first()).toBeVisible();
	await expect(page.locator('.summary')).toContainText('Semantic matches');
	await shot(page, 'matches');
	await back(page).press('Escape');
	await expect(fallback(page)).toBeVisible();
	for (const term of ['from:nobody', '"absent phrase"', '-coffee from:nobody', '🪷']) {
		await input(page).fill(term);
		await expect(page.getByText(/No matches in/)).toBeVisible();
		await expect(fallback(page)).toHaveCount(0);
	}
	await input(page).fill('in:likes "night train" -fern railway');
	await fallback(page).click();
	await expect(page.locator('article')).toHaveCount(1);
	await expect(page.locator('article')).toContainText('Lisbon');
	await input(page).fill('from:mina library');
	await input(page).press('Enter');
	await expect(page.locator('article')).toHaveCount(1);
	const url = page.url();
	await similar(page).click();
	await expect(page.locator('.summary')).toContainText('Similar posts');
	await expect(similar(page).first()).toBeVisible();
	await expect(page.getByText(/tiny library/)).toHaveCount(0);
	for (const a of await page.locator('article').all()) await expect(a).toContainText('Mina');
	await expect(input(page)).toHaveValue('from:mina library');
	expect(page.url()).toBe(url);
	await shot(page, 'similar');
	await back(page).click();
	await expect(page.getByText(/tiny library/)).toBeVisible();
	await input(page).fill('provider:eurosky midnight');
	await input(page).press('Enter');
	await expect(page.getByText(/midnight ferry/)).toBeVisible();
	await similar(page).click();
	await expect(similar(page).first()).toBeVisible();
	await expect(page.getByText(/midnight ferry/)).toHaveCount(0);
	await expect(page).not.toHaveURL(/midnight|ferry|eurosky/);
	for (const a of await page.locator('article').all())
		await expect(a.getByRole('button', { name: /Eurosky/ })).toBeVisible();
	await back(page).click();
	await expect(page.getByText(/midnight ferry/)).toBeVisible();
	await similar(page).click();
	await input(page).fill('coffee');
	await expect(page.locator('article')).toHaveCount(2);
	await expect(back(page)).toHaveCount(0);
	await expect(page.locator('body')).not.toContainText(/ferry|Robin Fox|Eurosky/);
	await page.reload();
	await expect(similar(page).first()).toBeVisible();
	await similar(page).first().click();
	await settings(page).click();
	await setting(page).uncheck();
	await expect(back(page)).toHaveCount(0);
	await expect(similar(page)).toHaveCount(0);
	await expect(page.locator('article')).toHaveCount(14);
	// Verify every cache hit, even the small tokenizer files. A bad entry
	// requires an explicit retry and must not trigger a replacement fetch.
	await page.evaluate(async () => {
		const cache = await caches.open('atmo-potion-v1');
		const config = (await cache.keys()).find((r) => r.url.endsWith('tokenizer_config.json'))!;
		await cache.put(config, new Response('{}'));
	});
	await setting(page).check();
	await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
	await page.reload();
	await settings(page).click();
	await expect(page.getByRole('button', { name: 'Retry download' })).toBeVisible();
	await expect(page.locator('article')).toHaveCount(14);
	expect(requests).toEqual([]);
});
