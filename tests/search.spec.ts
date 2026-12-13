import { test, expect, type Page } from '@playwright/test';

test('video plays on demand even when the browser advertises native HLS', async ({ page }) => {
	await page.addInitScript(() => {
		const canPlay = HTMLMediaElement.prototype.canPlayType;
		HTMLMediaElement.prototype.canPlayType = function (type) {
			return /mpegurl/i.test(type) ? 'maybe' : canPlay.call(this, type);
		};
	});
	const requests: string[] = [];
	page.on('request', (req) => {
		if (req.url().includes('/demo/clip.')) requests.push(req.url());
	});
	await page.goto('/search?demo#q=has%3Avideo');
	const video = page.locator('video').first();
	const play = page.getByRole('button', { name: /^Play video/ });
	await expect(play).toBeVisible();
	expect(requests).toEqual([]);
	await play.click();
	await expect(video).toHaveAttribute('src', /^blob:/);
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
		.toBeGreaterThan(0.1);
	await video.evaluate((v: HTMLVideoElement) => {
		v.pause();
		return v.play();
	});
	expect(requests.filter((url) => url.endsWith('.m3u8'))).toHaveLength(1);
});

let errors: string[];
test.beforeEach(async ({ page }) => {
	errors = [];
	page.on('pageerror', (err) => errors.push(err.message));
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
async function capture(page: Page, name: string) {
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		.toBe(true);
	if (process.env.SHOTS)
		await page.screenshot({
			path: `${process.env.SHOTS}/${test.info().project.name}-${name}.png`,
			animations: 'disabled'
		});
}
test('logged out, failed consent and public metadata', async ({ page, request }) => {
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
	await capture(page, 'login');
	await page.goto('/oauth/callback#error=access_denied');
	await expect(page.getByRole('alert')).toContainText('Sign-in');
	await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
		'content',
		'https://bluesky.atmo.tools/share.png'
	);
	const metadata = await (await request.get('/oauth-client-metadata.json')).json();
	const loopbackScope = await page.evaluate(async () => {
		const lib = '/src/lib/';
		return (await import(lib + 'auth.ts')).auth.metadata.scope;
	});
	expect(loopbackScope).toBe(metadata.scope);
	expect(metadata.client_id).toBe('https://bluesky.atmo.tools/oauth-client-metadata.json');
	expect(metadata.redirect_uris).toEqual(['https://bluesky.atmo.tools/oauth/callback']);
	expect(decodeURIComponent(metadata.scope)).toBe(
		[
			'atproto',
			'rpc:app.bsky.bookmark.getBookmarks?aud=*',
			...['api.bsky.app', 'api.eurosky.network', 'api.blacksky.community'].map(
				(host) => `rpc:app.bsky.bookmark.getBookmarks?aud=did:web:${host}#bsky_appview`
			)
		].join(' ')
	);
});
test('local index, rapid source changes, operators and deep links', async ({ page }) => {
	await page.goto('/search?demo');
	const posts = page.getByRole('article');
	const search = page.getByRole('combobox', { name: 'Search', exact: true });
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	await expect(posts).toHaveCount(14);
	await capture(page, 'public');
	await page.keyboard.press('/');
	await expect(search).toBeFocused();
	await search.fill('"night train" -fern');
	await expect(posts).toHaveCount(2);
	await search.fill('in:bookmarks');
	await search.fill('in:posts');
	await search.fill('in:replies "night train" -fern');
	await expect(page.getByText('No matches in replies to you')).toBeVisible();
	await search.fill('');
	await search.fill('in:reposts from:nina has:image');
	await search.press('Enter');
	await expect(posts).toHaveCount(1);
	await expect(posts.first()).toContainText('bookshops');
	await expect(page).toHaveURL(/q=in%3Areposts.*has%3Aimage/);
	await page.reload();
	await expect(search).toHaveValue('in:reposts from:nina has:image');
	await expect(page.locator('.query-mirror .operator')).toHaveCount(3);
	await expect(page.locator('.summary')).not.toContainText('Reposts');
	await button('Clear search').click();
	await search.press('Escape');
	await search.fill('from:mina');
	await expect(page.getByRole('option', { name: '@mina.example.com' })).toBeVisible();
	await capture(page, 'suggestions');
	await search.press('ArrowDown');
	await search.press('Enter');
	await expect(search).toHaveValue('from:mina.example.com ');
	await expect(posts).toHaveCount(3);
	await search.click();
	await page.getByRole('option', { name: /^In…/ }).click();
	await page.getByLabel('Bookmarks', { exact: true }).check();
	await button('Done').click();
	await expect(posts).toHaveCount(2);
	await capture(page, 'bookmarks');
	await button('Account and storage').click();
	await button('Exit demo').click();
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
	await expect(posts).toHaveCount(0);
});
test('worker observes committed updates from another tab, discards late requests and isolates owners', async ({
	page,
	context
}) => {
	test.skip(
		test.info().project.name === 'phone',
		'Exercise the engine once, not once per viewport'
	);
	const response = await page.goto('/search?demo');
	expect(response?.status()).toBe(200);
	const input = page.getByRole('combobox', { name: 'Search', exact: true });
	await input.fill('bluebird');
	await expect(page.getByText('No matches in your history')).toBeVisible();
	const writer = await context.newPage();
	await writer.goto('/map.svg');
	const write = async (score: number) =>
		writer.evaluate(async (score) => {
			const lib = '/src/lib/';
			const { Archive } = await import(lib + 'db.ts');
			const { fixture } = await import(lib + 'fixtures.ts');
			const db = new Archive('local-demo');
			const posts = Array.from({ length: score === 1 ? 1500 : 1 }, (_, i) => ({
				...fixture(1),
				uri: `at://did:plc:benchonlyaaaaaaaaaaaaaaa/app.bsky.feed.post/sample${i}`,
				record: { text: `bluebird ${i}`, createdAt: '2026-02-01T00:00:00Z' },
				likeCount: score
			}));
			await db.save('likes', posts, new AbortController().signal);
			db.close();
		}, score);
	await write(1);
	await expect(page.getByRole('article')).toHaveCount(25);
	await page.getByRole('button', { name: 'Show more' }).click();
	await expect(page.getByRole('article')).toHaveCount(50);
	await input.fill('bluebird likes:50');
	await expect(page.getByRole('article')).toHaveCount(0);
	await write(99);
	await expect(page.getByRole('article')).toHaveCount(1);
	await writer.close();
	const isolation = await page.evaluate(async () => {
		const worker = new Worker('/src/lib/index.worker.ts', { type: 'module' });
		function open(archive: string, source: string) {
			const { port1, port2 } = new MessageChannel();
			worker.postMessage({ archive, did: archive, source, port: port2 }, [port2]);
			return port1;
		}
		const a = open('local-demo', 'public');
		a.postMessage({ type: 'search', q: '', order: 'Newest', id: 1, limit: 25 });
		const partial = await new Promise<number>((resolve) => {
			a.onmessage = (e) => {
				if (e.data.type === 'results' && e.data.count) resolve(e.data.count);
			};
		});
		for (let id = 2; id < 22; id++)
			a.postMessage({
				type: 'search',
				q: id === 21 ? 'bluebird likes:50' : 'blue',
				order: 'Newest',
				id,
				limit: 25
			});
		const result = await new Promise<number>((resolve) => {
			a.onmessage = (e) => {
				if (e.data.type === 'results' && e.data.id === 21 && e.data.count === 1514)
					resolve(e.data.total);
			};
		});
		const b = open('another-synthetic-owner', 'all');
		b.postMessage({ type: 'search', q: '', order: 'Newest', id: 1, limit: 25 });
		const empty = await new Promise<number>((resolve) => {
			b.onmessage = (e) => {
				if (e.data.type === 'ready')
					b.postMessage({ type: 'search', q: '', order: 'Newest', id: 2, limit: 25 });
				if (e.data.type === 'results' && e.data.id === 2) resolve(e.data.total);
			};
		});
		worker.terminate();
		return { partial, result, empty };
	});
	expect(isolation.result).toBe(1);
	expect(isolation.partial).toBeLessThan(1514);
	expect(isolation.empty).toBe(0);
});
test('focused menu, submitted history and scoped private searches', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.goto('/search?demo');
	const input = page.getByRole('combobox', { name: 'Search', exact: true });
	const menu = page.getByRole('listbox');
	const posts = page.getByRole('article');
	await expect(posts).toHaveCount(14);
	const top = await posts.first().evaluate((el) => el.getBoundingClientRect().top);
	const urls: string[] = [];
	page.on('request', (req) => urls.push(req.url()));
	await input.click();
	await expect(menu.getByRole('option')).toHaveText([
		'In… ›',
		'From…',
		'Mentioning…',
		'Since…',
		'Until…',
		'In language…',
		'Linking to…',
		'From you',
		'Following',
		'With media',
		'With video',
		'Replies',
		'No replies',
		'More…'
	]);
	await capture(page, 'focused');
	expect(await posts.first().evaluate((el) => el.getBoundingClientRect().top)).toBe(top);
	expect(urls.filter((url) => url.includes('xrpc'))).toEqual([]);
	await input.press('Escape');
	await expect(menu).toBeHidden();
	for (const q of ['coffee', 'bookshops', 'night train']) {
		await input.fill(q);
		await input.press('Enter');
		await expect(menu).toBeHidden();
	}
	await input.fill('not submitted');
	await input.fill('');
	await expect(menu.getByRole('option')).toHaveCount(17);
	await expect(menu.getByRole('option').first()).toHaveText('night train');
	await expect(posts).toHaveCount(14);
	await capture(page, 'recent');
	await page.emulateMedia({ colorScheme: 'light' });
	await capture(page, 'recent-light');
	await page.getByRole('button', { name: 'Forget bookshops' }).click();
	await expect(menu.getByRole('option')).toHaveCount(16);
	await menu.getByRole('option', { name: 'coffee' }).click();
	await expect(posts).toHaveCount(2);
	await expect(menu).toBeHidden();
	await input.fill('in:bookmarks private-query');
	await input.press('Enter');
	await expect(page).not.toHaveURL(/private-query|bookmarks/);
	await input.fill('private-query');
	await input.press('Enter');
	await expect(page).not.toHaveURL(/private-query/);
	await input.fill('');
	await expect(menu.getByRole('option')).toHaveCount(14);
	await expect(menu.getByText('private-query')).toHaveCount(0);
	expect(
		await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))
	).not.toContain('private-query');
	await page.locator('.wordmark').click();
	await expect(menu).toBeHidden();
	await input.click();
	await expect(menu.getByRole('option')).toHaveCount(14);
});
test('inline choices, keyboard, touch and calendar share one editable query', async ({ page }) => {
	const phone = test.info().project.name === 'phone';
	if (phone) await page.setViewportSize({ width: 350, height: 568 });
	await page.goto('/search?demo');
	const input = page.getByRole('combobox', { name: 'Search', exact: true });
	const menu = page.getByRole('listbox');
	const posts = page.getByRole('article');
	const pick = async (name: string) => {
		const item = menu.getByRole('option', { name, exact: true });
		if (phone) await item.tap();
		else await item.click();
	};
	await expect(posts).toHaveCount(14);
	await input.click();
	await pick('With media');
	await expect(input).toHaveValue('has:media ');
	await expect(posts).toHaveCount(2);
	await expect(menu).toBeHidden();
	await input.press('End');
	await expect(menu.getByRole('option', { name: 'With media' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await pick('With video');
	await expect(input).toHaveValue('has:video ');
	await expect(posts).toHaveCount(1);
	await input.fill('');
	await pick('Following');
	await expect(posts).toHaveCount(5);
	await expect(input).toHaveValue('from:following ');
	await input.fill('');
	await pick('Replies');
	await expect(posts).toHaveCount(4);
	await input.press('End');
	await pick('No replies');
	await expect(posts).toHaveCount(10);
	await input.fill('');
	await pick('From…');
	await expect(input).toHaveValue('from:');
	await pick('@mina.example.com');
	await expect(posts).toHaveCount(3);
	await input.fill('night library fro train');
	await input.evaluate((el) => (el as HTMLInputElement).setSelectionRange(17, 17));
	await input.press('ArrowLeft');
	await input.press('ArrowRight');
	await input.press('Tab');
	await expect(input).toHaveValue('night library from: train');
	await input.pressSequentially('mi');
	await expect(menu.getByRole('option', { name: '@mina.example.com' })).toBeVisible();
	await input.press('ArrowDown');
	await input.press('Enter');
	await expect(input).toHaveValue('night library from:mina.example.com train');
	await expect(posts).toHaveCount(1);
	await capture(page, 'inline');
	if (phone) expect(await input.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
	expect(await input.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(36);
	await input.fill('');
	await input.fill('Mina');
	await pick('@mina.example.com');
	await expect(input).toHaveValue('from:mina.example.com ');
	await input.fill('');
	await pick('Linking to…');
	await pick('example.com');
	await expect(posts).toHaveCount(1);
	await input.fill('');
	await pick('In language…');
	await input.pressSequentially('eng');
	await input.press('Tab');
	await expect(input).toHaveValue('lang:en ');
	await input.fill('');
	await pick('Since…');
	await pick('Pick a date…');
	await capture(page, 'calendar');
	await page.locator('[data-today]').first().click();
	await expect(input).toHaveValue(/^since:\d{4}-\d\d-\d\d $/);
	await input.fill('coffee');
	await expect(menu).toBeHidden();
	await expect(posts).toHaveCount(2);
});
test('composition, mirror scrolling, keyboard date picker and explicit follow lookup', async ({
	page
}) => {
	await page.goto('/search?demo#q=from%3Afollowing');
	const input = page.getByRole('combobox', { name: 'Search', exact: true });
	const posts = page.getByRole('article');
	await expect(page.getByRole('button', { name: 'Load following' })).toBeVisible();
	await expect(posts).toHaveCount(0);
	await input.press('Enter');
	await expect(posts).toHaveCount(5);
	const query = 'long phrase '.repeat(12) + 'has:media';
	await input.fill(query);
	await input.press('End');
	const mirror = page.locator('.query-mirror');
	await expect(mirror).toHaveText(query);
	await expect.poll(() => input.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
	await expect
		.poll(() => mirror.evaluate((el) => el.scrollLeft))
		.toBe(await input.evaluate((el) => el.scrollLeft));
	await input.fill('from:');
	await input.dispatchEvent('compositionstart');
	await input.press('Enter');
	await expect(input).toHaveValue('from:');
	await input.dispatchEvent('compositionend');
	await input.fill('until:');
	await input.press('Enter');
	await expect(page.getByRole('dialog', { name: 'Pick a date' })).toBeVisible();
	await expect(page.locator('[data-calendar-day][data-today]')).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Enter');
	await expect(input).toHaveValue(/^until:\d{4}-\d\d-\d\d $/);
	await input.fill('');
	await input.press('Tab');
	await expect(page.getByLabel('Sort posts')).toBeFocused();
});
test('bookmark login requests the exact read method for all audiences and does not carry private search text', async ({
	page
}) => {
	await page.route('**/src/lib/auth.ts*', (r) =>
		r.fulfill({
			contentType: 'text/javascript',
			body: `export const auth={init:async()=>{},user:{subscribe(fn){fn({did:null,isInitializing:false});return ()=>{}}},login:async(handle,options)=>{window.loginOptions=options;throw Error('mock login')}};`
		})
	);
	await page.goto('/search#source=bookmarks&q=private%20words');
	await page.getByPlaceholder('Handle').fill('reader.example.com');
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect
		.poll(() => page.evaluate(() => Reflect.get(window, 'loginOptions')))
		.toEqual({
			scope: ['atproto', 'rpc:app.bsky.bookmark.getBookmarks?aud=*'],
			returnTo: '/search#source=bookmarks'
		});
	await page.getByLabel(/Sync bookmarks from/).uncheck();
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect
		.poll(() => page.evaluate(() => Reflect.get(window, 'loginOptions')))
		.toEqual({ scope: ['atproto'], returnTo: '/search' });
});
test('overlapping bookmark pages keep their origins and sort without counting duplicates', async ({
	page
}) => {
	test.skip(test.info().project.name === 'phone', 'Run the large archive case once');
	await page.goto('/search?demo#source=bookmarks');
	const posts = page.getByRole('article');
	await expect(posts).toHaveCount(9);
	await page.evaluate(async () => {
		const lib = '/src/lib/';
		const { Archive } = await import(lib + 'db.ts');
		const { fixture } = await import(lib + 'fixtures.ts');
		const db = new Archive('local-demo');
		const signal = new AbortController().signal;
		const list = Array.from({ length: 60 }, (_, i) => ({
			...fixture(1),
			uri: `${fixture(1).uri}case${i}`,
			record: { text: `puffin ${i}`, createdAt: '2026-03-01T00:00:00Z' },
			likeCount: i
		}));
		for (const [provider, rows] of [
			['eurosky', list.slice(0, 40)],
			['blacksky', list.slice(20)]
		] as const)
			await db.save('bookmarks', rows, signal, undefined, {
				bookmarks: { provider, dates: new Map(rows.map((post) => [post.uri, null])) }
			});
		db.close();
	});
	await page.getByRole('combobox', { name: 'Search', exact: true }).fill('in:bookmarks puffin');
	await page.getByLabel('Sort posts').selectOption({ label: 'Most liked' });
	await expect(page.getByText('60 posts', { exact: true })).toBeVisible();
	await expect(posts).toHaveCount(25);
	await expect(posts.first()).toContainText('puffin 59');
	const more = page.getByRole('button', { name: 'Show more' });
	await more.click();
	await expect(posts).toHaveCount(50);
	await more.click();
	await expect(posts).toHaveCount(60);
	await expect(
		posts.nth(25).getByRole('button', { name: /Matched in Bookmarks/ })
	).toHaveAccessibleName(/Eurosky.*Blacksky/);
	await expect(
		posts.last().getByRole('button', { name: /Matched in Bookmarks/ })
	).toHaveAccessibleName(/Eurosky/);
	expect(
		new Set(
			await posts
				.locator('.open')
				.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))
		).size
	).toBe(60);
	await page.getByRole('combobox', { name: 'Search', exact: true }).fill('in:likes');
	await expect(posts).toHaveCount(8);
	await expect(posts.getByRole('button', { name: /Bookmark|Eurosky|Blacksky/ })).toHaveCount(0);
});
