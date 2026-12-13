import { test, expect, type Page } from '@playwright/test';

let errors: string[];
test.beforeEach(async ({ page }) => {
	errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.hostname !== '127.0.0.1') {
			errors.push(url.hostname);
			return route.abort();
		}
		return route.continue();
	});
});
test.afterEach(() => expect(errors).toEqual([]));
const search = (page: Page) => page.getByRole('combobox', { name: 'Search', exact: true });
const articles = (page: Page) => page.getByRole('article');
async function shot(page: Page, name: string) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	if (process.env.SHOTS)
		await page.screenshot({
			path: `${process.env.SHOTS}/${test.info().project.name}-${name}.png`,
			animations: 'disabled'
		});
}
async function check(page: Page, list: number[]) {
	await expect
		.poll(() =>
			page
				.locator('article .open')
				.evaluateAll((nodes) =>
					nodes.map((n) => Number((n as HTMLAnchorElement).href.split('demo').at(-1)))
				)
		)
		.toEqual(list);
}
const all = Array.from({ length: 15 }, (_, i) => i);
const publicIds = all.filter((i) => i !== 13);
const likes = [0, 1, 2, 4, 5, 6, 9, 12];

test('keyboard and touch: one picker handles scope, union, reset and private opt-in', async ({
	page
}) => {
	const phone = test.info().project.name === 'phone';
	if (phone) await page.setViewportSize({ width: 350, height: 568 });
	await page.goto('/search?demo');
	const input = search(page);
	await check(page, publicIds);
	await input.click();
	if (phone) await page.getByRole('option', { name: /^In…/ }).tap();
	else {
		await input.press('ArrowDown');
		await input.press('Enter');
	}
	const picker = page.getByRole('dialog', { name: 'Search in' });
	const likesBox = picker.getByLabel('Likes', { exact: true });
	await expect(likesBox).toBeFocused();
	await shot(page, 'collections');
	if (phone) await likesBox.tap();
	else await likesBox.press('Space');
	await check(page, likes);
	const saved = picker.getByLabel('Bookmarks', { exact: true });
	if (phone) await saved.tap();
	else {
		await likesBox.press('Tab');
		await saved.press('Space');
	}
	await check(page, [0, 1, 2, 4, 5, 6, 7, 8, 9, 12, 13]);
	await expect(input).toHaveValue('in:likes in:bookmarks');
	await expect(page.locator('.query-mirror .operator')).toHaveCount(2);
	await expect(
		articles(page)
			.first()
			.getByRole('button', { name: /Matched in Likes, Bookmarks/ })
	).toBeVisible();
	await shot(page, 'multi-select');
	await picker.getByText('Bookmarked on…').click();
	await picker.getByLabel('Eurosky').check();
	await check(page, [0, 1, 7, 13]);
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(input).toBeFocused();
	await input.click();
	await page.getByRole('option', { name: /^In…/ }).click();
	await saved.uncheck();
	await check(page, [0, 1]);
	await expect(input).toHaveValue('in:likes provider:eurosky');
	await picker.getByRole('button', { name: 'All public' }).click();
	await check(page, publicIds);
	await picker.getByLabel(/Include bookmarks/).check();
	await check(page, all);
	await picker.getByRole('button', { name: 'Done' }).click();
	await input.fill('coffee');
	await input.press('Enter');
	await check(page, [1, 5, 13]);
	await expect(page).not.toHaveURL(/coffee/);
	await shot(page, 'private-coffee');
	await page.reload();
	await check(page, publicIds);
	await expect(input).toHaveValue('');
	await expect(page.getByRole('group', { name: 'Bookmark sources' })).toHaveCount(0);
});

test('In… leaves room to type, and old private query links open locally without surviving reload', async ({
	page
}) => {
	await page.goto('/search?demo#q=in%3Abookmarks%20midnight');
	const input = search(page);
	await check(page, [13]);
	await expect(page).not.toHaveURL(/midnight|bookmarks/);
	await page.reload();
	await check(page, publicIds);
	await input.click();
	await page.getByRole('option', { name: /^In…/ }).click();
	await page.getByLabel('Bookmarks', { exact: true }).check();
	await page.getByRole('button', { name: 'Done' }).click();
	await page.keyboard.type('coffee');
	await expect(input).toHaveValue('in:bookmarks coffee');
	await check(page, [1, 5, 13]);
	await input.press('Enter');
	await expect(page).not.toHaveURL(/coffee/);
});

test('published vs interaction, incoming vs outgoing replies and provider intersections', async ({
	page
}) => {
	await page.goto('/search?demo&source=replies');
	const input = search(page);
	await check(page, [4, 7, 11]);
	await expect(input).toHaveValue('in:replies');
	await input.fill('in:posts is:reply');
	await input.press('Enter');
	await check(page, [10]);
	await page.goBack();
	await check(page, [4, 7, 11]);
	await page.goForward();
	await check(page, [10]);
	await input.fill('in:likes since:2026-12-01');
	await expect(page.getByText('No matches in likes')).toBeVisible();
	await input.fill('in:likes acted:2026-12-01 before:2026-12-04');
	await check(page, [0, 1, 2]);
	await page.getByLabel('Sort posts').selectOption({ label: 'Latest interaction' });
	await check(page, [2, 1, 0]);
	await expect(articles(page).first()).toContainText('Interacted 2026-12-03');
	await input.press('Escape');
	await shot(page, 'activity');
	await input.fill('in:likes in:bookmarks in:reposts #maps');
	await check(page, [2]);
	await expect(
		articles(page)
			.first()
			.getByRole('button', { name: /Matched in Likes, Reposts, Bookmarks/ })
	).toBeVisible();
	await expect(articles(page).first()).toContainText('Interacted 2026-12-12');
	await input.fill('provider:bluesky #maps');
	await expect(articles(page).first()).toContainText('Interacted 2026-12-06');
	await input.fill('provider:eurosky');
	await check(page, [0, 1, 7, 13]);
	await input.fill('provider:eurosky in:likes');
	await check(page, [1, 0]);
	await input.fill('in:posts');
	await check(page, [3, 8, 10]);
	await expect(articles(page).first()).toContainText('Interaction date unknown');
	await expect(
		articles(page).getByRole('button', { name: /Bookmark|Eurosky|Blacksky/ })
	).toHaveCount(0);
});

test('private drafts never enter history or recents through edits, suggestions or a scope switch', async ({
	page
}) => {
	const seen: string[] = [];
	page.on('framenavigated', (frame) => seen.push(frame.url()));
	page.on('request', (req) => seen.push(req.url(), req.headers().referer ?? ''));
	await page.goto('/search?demo');
	const input = search(page);
	await check(page, publicIds);
	await input.fill('covert-token');
	await input.pressSequentially(' in:boo');
	await page.getByRole('option', { name: /Bookmarks/ }).click();
	await input.press('Enter');
	await input.fill('covert-token in:bookmark');
	await input.press('Enter');
	await input.fill('covert-token');
	await input.press('Enter');
	await page.getByLabel('Sort posts').selectOption({ label: 'Oldest' });
	await input.fill('covert-token "covert-draft"');
	await input.press('Enter');
	await input.fill('');
	await expect(page.getByRole('listbox')).not.toContainText('covert');
	await input.fill('in:bookmarks from:ro');
	await page.getByRole('option', { name: /robin.example/ }).click();
	await check(page, [13]);
	await input.click();
	await page.getByRole('option', { name: /^In…/ }).click();
	await page.getByRole('button', { name: 'All public' }).click();
	await page.getByRole('button', { name: 'Done' }).click();
	await expect(input).toHaveValue('');
	await check(page, publicIds.toReversed());
	await input.fill('from:ro');
	await expect(page.getByText('No matches in your history')).toBeVisible();
	await expect(page.getByRole('option', { name: /robin.example/ })).toHaveCount(0);
	await input.fill('midnight ferry');
	await expect(page.getByText('No matches in your history')).toBeVisible();
	await input.fill('');
	await expect(page.getByRole('option', { name: /robin|covert/ })).toHaveCount(0);
	seen.push(
		await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))
	);
	expect(seen.join('\n')).not.toMatch(/covert|robin.example/);
});

test('a cross-tab writer adds overlapping public and private pages, revises a tie and updates provenance', async ({
	page,
	context
}) => {
	test.skip(test.info().project.name === 'phone', 'Single worker stress case');
	await page.goto('/search?demo');
	await check(page, publicIds);
	const writer = await context.newPage();
	await writer.goto('/map.svg');
	const write = async (second: boolean) =>
		writer.evaluate(async (second) => {
			const lib = '/src/lib/';
			const { Archive } = await import(lib + 'db.ts');
			const { fixture } = await import(lib + 'fixtures.ts');
			const db = new Archive('local-demo');
			const signal = new AbortController().signal;
			const rows = Array.from({ length: 100 }, (_, i) => ({
				...fixture(1),
				uri: `${fixture(1).uri}case${String(i).padStart(3, '0')}`,
				record: { text: `pigeon ${i}`, createdAt: '2026-02-01T00:00:00Z' },
				likeCount: i % 4
			}));
			if (!second) {
				await db.save('likes', rows.slice(0, 40), signal);
				await db.save('reposts', rows.slice(20, 70), signal);
				await db.save('bookmarks', rows.slice(30), signal);
			} else {
				await db.save('reposts', [{ ...rows[99], likeCount: 500 }], signal);
				await db.save('bookmarks', [rows[99]], signal, undefined, {
					bookmarks: {
						provider: 'blacksky',
						dates: new Map([[rows[99].uri, '2026-12-01T00:00:00Z']])
					}
				});
			}
			db.close();
		}, second);
	const input = search(page);
	await input.fill('pigeon');
	await write(false);
	await expect(page.getByText('70 posts', { exact: true })).toBeVisible();
	await input.fill('pigeon in:likes in:reposts in:bookmarks');
	await expect(page.getByText('100 posts', { exact: true })).toBeVisible();
	await page.getByLabel('Sort posts').selectOption({ label: 'Most liked' });
	const expected = Array.from({ length: 100 }, (_, i) => i).sort(
		(a, b) => (b % 4) - (a % 4) || a - b
	);
	const read = () =>
		page
			.locator('article .open')
			.evaluateAll((nodes) =>
				nodes.map((n) => Number((n as HTMLAnchorElement).href.split('case').at(-1)))
			);
	for (const n of [25, 50, 75, 100]) {
		if (n > 25) await page.getByRole('button', { name: 'Show more' }).click();
		await expect.poll(read).toEqual(expected.slice(0, n));
	}
	await write(true);
	await expect.poll(read).toEqual([99, ...expected.filter((n) => n !== 99)]);
	await expect(
		articles(page)
			.first()
			.getByRole('button', { name: /Blacksky/ })
	).toBeVisible();
	await input.fill('pigeon in:reposts in:likes');
	await expect(page.getByText('71 posts', { exact: true })).toBeVisible();
	await expect(page.locator('article')).toHaveCount(25);
	await expect(
		articles(page)
			.first()
			.getByRole('button', { name: /Bookmark|Blacksky/ })
	).toHaveCount(0);
	await writer.close();
});
