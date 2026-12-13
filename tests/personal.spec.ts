import { test, expect, type Page } from '@playwright/test';

let errors: string[];
test.beforeEach(async ({ page }) => {
	errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/*', (r) => {
		if (new URL(r.request().url()).hostname === '127.0.0.1') return r.continue();
		errors.push('unexpected external request');
		return r.abort();
	});
});
test.afterEach(() => expect(errors).toEqual([]));
const search = (page: Page) => page.getByRole('combobox', { name: 'Search', exact: true });
const settings = (page: Page) => page.getByRole('button', { name: 'Account and storage' });
const phone = () => test.info().project.name === 'phone';

test('preferred social app changes result links immediately and survives reload', async ({
	page
}) => {
	await page.goto('/search?demo');
	const post = page.locator('article .open').first();
	await expect(post).toHaveAttribute('href', /^https:\/\/bsky\.app\/profile\//);
	const path = new URL((await post.getAttribute('href'))!).pathname;
	await settings(page).click();
	const picker = page.getByLabel('Preferred social app');
	await picker.selectOption({ label: 'atmo.social' });
	await expect(post).toHaveAttribute('href', 'https://atmo.social' + path);
	await expect(post).toHaveAttribute('title', 'Open on atmo.social');
	await expect(page.locator('article a[href="https://example.com/rail"]').first()).toBeAttached();
	await shot(page, 'client');
	await page.reload();
	await expect(post).toHaveAttribute('href', 'https://atmo.social' + path);
	await settings(page).click();
	await expect(picker).toHaveValue('atmo');
	await picker.selectOption('custom');
	const url = page.getByLabel('Client URL');
	await url.fill('https://social.example/?q=test');
	await url.press('Enter');
	await expect(page.getByRole('alert')).toContainText('web address');
	await expect(post).toHaveAttribute('href', 'https://atmo.social' + path);
	await url.fill('https://social.example/app/');
	await url.press('Enter');
	await expect(post).toHaveAttribute('href', 'https://social.example/app' + path);
	await page.reload();
	await expect(post).toHaveAttribute('href', 'https://social.example/app' + path);
	await settings(page).click();
	await picker.selectOption('bluesky');
	await expect(post).toHaveAttribute('href', 'https://bsky.app' + path);
});

async function shot(page: Page, name: string) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	if (process.env.SHOTS)
		await page.screenshot({
			path: `${process.env.SHOTS}/${test.info().project.name}-${name}.png`,
			animations: 'disabled'
		});
}
const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const wildcard = 'rpc:app.bsky.bookmark.getBookmarks?aud=*';
const login = ['atproto', wildcard];
const proxies = ['api.bsky.app', 'api.eurosky.network', 'api.blacksky.community'].map(
	(host) => `did:web:${host}#bsky_appview`
);
const legacy = [
	'atproto',
	`rpc:app.bsky.bookmark.getBookmarks?aud=${encodeURIComponent(proxies[0])}`
];
const calls = (page: Page): Promise<string[]> => page.evaluate(() => Reflect.get(window, 'calls'));
async function mock(
	page: Page,
	requested: string[] | null = login,
	granted = login,
	mode = 'normal'
) {
	await page.route('**/@svelte-atproto_oauth_bsky.js*', (r) =>
		r.fulfill({
			contentType: 'text/javascript',
			body: 'export const getDetailedProfile=async()=>null;'
		})
	);
	await page.route('**/src/lib/auth.ts*', (r) =>
		r.fulfill({
			contentType: 'text/javascript',
			body: `
	import {fixture} from '/src/lib/fixtures.ts';
	const did=${JSON.stringify(did)}, proxies=${JSON.stringify(proxies)}, mode=${JSON.stringify(mode)};
	const permissions={did,requestedScope:${JSON.stringify(requested)},grantedScope:${JSON.stringify(granted)}};
	window.calls=[];window.public=[];
	const client={get:async(method,opts)=>{window.public.push(opts.params.collection);return {ok:true,data:{records:[]}}},clone:({proxy})=>({get:async(method,{params:{cursor}})=>{
		if(method!=='app.bsky.bookmark.getBookmarks'||!proxies.includes(proxy))throw Error('wrong route');
		window.calls.push(proxy);
		const n=proxies.indexOf(proxy);
		if(n===1 && (mode==='permanent' || (mode==='failure' && window.calls.filter(c=>c===proxy).length===1))) throw Error('unavailable');
		const i=Number(cursor??0);
		const item=fixture(mode==='long'&&n===0?i:[0,1,13][n]);
		return {ok:true,data:{bookmarks:[{subject:{uri:item.uri,cid:item.cid},createdAt:'2026-03-01T04:05:00Z',item}],cursor:mode==='long' && n===0 && i<12?String(i+1):undefined}};
	}})};
	const listeners=new Set();window.switchUser=()=>{sessionStorage.setItem('test-switched','yes');for(const fn of listeners)fn({did:'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'});};
	export const auth={init:async()=>{},user:{subscribe(fn){listeners.add(fn);fn(sessionStorage.getItem('test-switched')?{did:null,isInitializing:false}:{did,client,permissions,authorizationError:mode==='denied'?'denied':null});return ()=>listeners.delete(fn)}},requestPermissions:async(...args)=>{window.upgrade=args;throw Error('rejected')},login:async(...args)=>{window.login=args;throw Error('rejected')}};
	`
		})
	);
}

test('immediate three-service search, private from first render, explicit public mode and local-only Retry', async ({
	page
}) => {
	await mock(page);
	const urls: string[] = [];
	page.on('framenavigated', (frame) => urls.push(frame.url()));
	await page.goto('/search');
	const input = search(page);
	await expect(page.getByRole('article')).toHaveCount(3);
	expect((await calls(page)).sort()).toEqual([...proxies].sort());
	await expect(input).toHaveAttribute('placeholder', 'Search');
	await expect(page.locator('.summary [role="status"]')).toHaveText('3 posts');
	await shot(page, 'signed-in');
	await input.fill('covert-initial');
	await input.press('Enter');
	await input.fill('covert-second in:bookmarks');
	await input.press('Enter');
	await input.fill('covert-second in:bookmark');
	await input.press('Enter');
	await input.fill('');
	await expect(page.getByRole('listbox')).not.toContainText('covert');
	await page.getByRole('option', { name: /^In…/ }).click();
	await page.getByLabel(/Include bookmarks/).uncheck();
	await page.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByText('No posts yet')).toBeVisible();
	await input.fill('from:robin');
	await expect(page.getByText('No matches in your history')).toBeVisible();
	await expect(page.getByRole('option', { name: /robin.example/ })).toHaveCount(0);
	await page.evaluate(() => {
		const send = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.source === 'all') {
				Worker.prototype.postMessage = send;
				message.port.postMessage({ type: 'error' });
				return;
			}
			Reflect.apply(send, this, [message, ...args]);
		};
	});
	await input.fill('provider:bluesky');
	await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
	await expect(page.getByRole('article')).toHaveCount(1);
	await input.fill('in:bookmarks covert-account');
	await input.press('Enter');
	expect((await calls(page)).sort()).toEqual([...proxies].sort());
	expect(await page.evaluate(() => Reflect.get(window, 'public'))).toHaveLength(3);
	urls.push(
		await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]))
	);
	expect(urls.join(' ')).not.toContain('covert');
	await page.evaluate(() => Reflect.get(window, 'switchUser')());
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
	await expect(input).toHaveCount(0);
	await expect(page).not.toHaveURL(/covert/);
});

test('link content does not choose routes; independent exceptional recovery stays in settings', async ({
	page
}) => {
	await mock(page, login, login, 'failure');
	await page.goto('/search#q=provider%3Aeurosky%20private-terms');
	await expect(page.getByText('Some history is unavailable.')).toBeVisible();
	await expect(page).not.toHaveURL(/private-terms/);
	await expect(page.getByRole('button', { name: /Retry|Refresh|Continue|Sync/ })).toHaveCount(0);
	expect((await calls(page)).sort()).toEqual([...proxies].sort());
	await settings(page).click();
	await page.getByRole('button', { name: 'Retry Eurosky' }).click();
	await search(page).fill('provider:eurosky');
	await expect(page.getByRole('article')).toHaveCount(1);
	expect((await calls(page)).slice(3)).toEqual([proxies[1]]);
});

test('legacy grant and refusal keep existing access, one explicit upgrade without terms', async ({
	page
}) => {
	await mock(page, legacy, legacy, 'denied');
	await page.goto('/search#source=bookmarks&q=private-words');
	await search(page).fill('in:bookmarks');
	await expect(page.getByRole('article')).toHaveCount(1);
	expect(await calls(page)).toEqual([proxies[0]]);
	await expect(page.getByRole('alert')).toContainText('Access wasn’t fully granted');
	await search(page).press('Escape');
	await shot(page, 'upgrade');
	await page.getByRole('button', { name: 'Connect bookmarks' }).click();
	await expect
		.poll(() => page.evaluate(() => Reflect.get(window, 'upgrade')))
		.toEqual([wildcard, { returnTo: '/search' }]);
	await expect(page).not.toHaveURL(/private-words/);
});

test('unrequested broad permission does not imply intent; reconnect only on click', async ({
	page
}) => {
	await mock(page, ['atproto']);
	await page.goto('/search#source=bookmarks&connect=eurosky');
	await expect(page.getByText('No local matches')).toBeVisible();
	expect(await calls(page)).toEqual([]);
	await settings(page).click();
	await page.getByRole('button', { name: 'Connect bookmarks' }).click();
	await expect
		.poll(() => page.evaluate(() => Reflect.get(window, 'login')))
		.toEqual([did, { scope: login, returnTo: '/search' }]);
	expect(await calls(page)).toEqual([]);
});

test('a reduced grant runs only its permitted proxy and keeps stored private placeholders isolated', async ({
	page
}) => {
	await mock(page, login, legacy);
	await page.goto('/search');
	await expect(page.getByRole('article')).toHaveCount(1);
	expect(await calls(page)).toEqual([proxies[0]]);
	await page.evaluate(async () => {
		const lib = '/src/lib/';
		const { Archive } = await import(lib + 'db.ts');
		const { demoDid, fixture } = await import(lib + 'fixtures.ts');
		const db = new Archive(demoDid);
		await db.posts.put({
			uri: fixture(13).uri,
			$type: 'app.bsky.feed.defs#notFoundPost',
			sources: ['bookmarks'],
			savedAt: 5,
			fetchedAt: 9
		});
		db.close();
	});
	await page.reload();
	await expect(page.getByText(/Some saved posts/)).toBeVisible();
	await search(page).fill('in:likes');
	await expect(page.getByText('No matches in likes')).toBeVisible();
	await expect(page.getByText(/Some saved posts/)).toHaveCount(0);
	expect(await calls(page)).toEqual([]);
});

test('two visible tabs share one sync and a warm reopen reads the cache', async ({
	page,
	context
}) => {
	test.skip(phone(), 'Multi-tab stress once');
	const other = await context.newPage();
	await other.route('**/*', (r) =>
		new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()
	);
	await Promise.all([mock(page), mock(other)]);
	await Promise.all([page.goto('/search'), other.goto('/search')]);
	for (const tab of [page, other]) {
		await expect(tab.getByRole('article')).toHaveCount(3);
		await expect(tab.getByLabel('Updating history')).toHaveCount(0);
	}
	expect([...(await calls(page)), ...(await calls(other))].sort()).toEqual([...proxies].sort());
	await other.reload();
	await expect(other.getByRole('article')).toHaveCount(3);
	await expect(other.getByLabel('Updating history')).toHaveCount(0);
	expect(await calls(other)).toEqual([]);
	await other.close();
});

test('a permanently unavailable proxy stops retrying without stopping fresh checks elsewhere', async ({
	page
}) => {
	test.skip(phone(), 'Clock and failure stress once');
	await mock(page, login, login, 'permanent');
	await page.clock.install();
	await page.goto('/search');
	await expect(page.getByRole('article')).toHaveCount(2);
	await settings(page).click();
	const retry = page.getByRole('button', { name: 'Retry Eurosky' });
	const requests = async () => (await calls(page)).filter((p) => p === proxies[1]).length;
	for (const [i, minutes] of [1, 2, 4].entries()) {
		await expect(retry).toBeVisible();
		await page.clock.fastForward(minutes * 60000 + 1000);
		await expect.poll(requests).toBe(i + 2);
	}
	await expect(retry).toBeVisible();
	await page.clock.fastForward(2 * 60 * 60 * 1000);
	await expect.poll(async () => (await calls(page)).filter((p) => p === proxies[0]).length).toBe(2);
	expect(await requests()).toBe(4);
	await expect(page.getByRole('article')).toHaveCount(2);
});

test('automatic catch-up resumes on reconnect, pauses hidden and stops at completion', async ({
	page,
	context
}) => {
	test.skip(phone(), 'Clock and network stress once');
	await mock(page, login, login, 'long');
	await page.clock.install();
	await page.goto('/search');
	await expect(page.getByRole('article')).toHaveCount(6);
	await context.setOffline(true);
	await expect(page.getByText(/Offline · Saved posts/)).toBeVisible();
	await shot(page, 'offline');
	await page.clock.fastForward(12_000);
	expect(await calls(page)).toHaveLength(7);
	await context.setOffline(false);
	await expect(page.getByRole('article')).toHaveCount(10);
	const hide = (hidden: boolean) =>
		page.evaluate((hidden) => {
			Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		}, hidden);
	await hide(true);
	await page.clock.fastForward(12_000);
	expect(await calls(page)).toHaveLength(12);
	await hide(false);
	await expect(page.getByRole('article')).toHaveCount(14);
	await page.clock.fastForward(90_000);
	expect(await calls(page)).toHaveLength(17);
});

test('one search popover: extra dates, thresholds, phrases, multiple authors and exclusions', async ({
	page
}) => {
	if (phone()) await page.setViewportSize({ width: 350, height: 568 });
	await page.goto('/search?demo');
	const input = search(page);
	const pick = async (name: string) => {
		const item = page.getByRole('option', { name, exact: true });
		if (phone()) await item.tap();
		else await item.click();
	};
	await expect(page.getByRole('article')).toHaveCount(14);
	await expect(
		page.getByRole('button', { name: /Filters|Search in:|Refresh|Continue/ })
	).toHaveCount(0);
	await input.click();
	await shot(page, 'one-menu');
	await pick('More…');
	await shot(page, 'more');
	await pick('Acted since…');
	await expect(input).toHaveValue('acted:');
	await pick('Pick a date…');
	await page.locator('[data-today]').first().click();
	await expect(input).toHaveValue(/^acted:\d{4}-\d\d-\d\d $/);
	await input.fill('night');
	await input.click();
	await pick('More…');
	await pick('Min. likes…');
	await expect(input).toHaveValue('night likes:');
	await input.pressSequentially('1');
	await input.press('Enter');
	await expect(page).toHaveURL(/night\+likes%3A1/);
	await input.fill('');
	await pick('More…');
	await pick('Exact phrase');
	await input.pressSequentially('night train');
	await expect(input).toHaveValue('"night train"');
	await input.press('Enter');
	await expect(page).toHaveURL(/night\+train/);
	await input.fill('"night train" from:mina from:sam -tag:maps -fern');
	await input.press('Enter');
	await expect(page.getByRole('article')).toHaveCount(1);
	await page.goBack();
	await expect(input).toHaveValue('"night train"');
});

test('quiet provenance is operable with five overlapping collections, private dates never reach public results', async ({
	page
}) => {
	if (phone()) await page.setViewportSize({ width: 350, height: 568 });
	await page.goto('/search?demo');
	await expect(page.getByRole('article')).toHaveCount(14);
	await page.evaluate(async () => {
		const lib = '/src/lib/';
		const { Archive } = await import(lib + 'db.ts');
		const { fixture } = await import(lib + 'fixtures.ts');
		const db = new Archive('local-demo');
		for (const source of ['posts', 'replies', 'reposts'])
			await db.save(source, [fixture(0)], new AbortController().signal);
		db.close();
	});
	const input = search(page);
	await input.fill('in:likes in:bookmarks in:posts in:reposts in:replies');
	await input.press('Enter');
	const first = page.getByRole('article').first();
	const button = first.getByRole('button', {
		name: /Matched in Likes, Posts, Reposts, Replies to you, Bookmarks/
	});
	await expect(button).toHaveAccessibleName(/Bluesky · 2026-12-07 00:00 UTC.*Eurosky.*Blacksky/);
	await expect(first).not.toContainText('Matched in');
	if (phone()) await button.tap();
	else {
		await button.hover();
		await expect(button).toHaveAttribute('title', /Eurosky.*2026-12-10/);
		await button.focus();
		await button.press('Enter');
	}
	const details = page.getByRole('dialog', { name: 'Match details' });
	await expect(details).toBeVisible();
	await expect(details).toContainText('Blacksky · 2026-12-13');
	await shot(page, 'provenance');
	await page.keyboard.press('Escape');
	await expect(details).toHaveCount(0);
	await input.fill('in:likes');
	await input.press('Enter');
	await expect(first.getByRole('button', { name: 'Matched in Likes', exact: true })).toBeVisible();
	await expect(first).not.toContainText('Bookmarks');
	expect(await first.evaluate((el) => el.outerHTML)).not.toMatch(/Eurosky|Blacksky|Bookmarked on/);
});

test('an ordinary author opt-out is visible to the signed-in viewer, warnings require their own reveal', async ({
	page
}) => {
	await page.goto('/search?demo');
	await expect(page.getByRole('article')).toHaveCount(14);
	async function mark(val: string) {
		await page.evaluate(async (val) => {
			const lib = '/src/lib/';
			const { Archive } = await import(lib + 'db.ts');
			const { fixture } = await import(lib + 'fixtures.ts');
			const db = new Archive('local-demo');
			const post = fixture(1);
			post.author.labels = [
				{
					src: post.author.did,
					uri: post.author.did,
					val: '!no-unauthenticated',
					cts: '2026-01-01T00:00:00Z'
				}
			];
			post.labels = [
				{ src: 'did:plc:ar7c4by46qjdydhdevvrndac', uri: post.uri, val, cts: '2026-01-01T00:00:00Z' }
			];
			post.record.text = 'Archived example';
			await db.save('likes', [post], new AbortController().signal);
			db.close();
		}, val);
	}
	await mark('bot');
	await expect(page.getByText('Archived example')).toBeVisible();
	await mark('graphic-media');
	await expect(page.getByText('Archived example')).toHaveCount(0);
	await expect(page.getByText('Graphic media')).toBeVisible();
	await shot(page, 'warning');
	await page.getByRole('button', { name: 'Show post' }).click();
	await expect(page.getByText('Archived example')).toBeVisible();
	await mark('nudity');
	await expect(page.getByText('Nudity')).toBeVisible();
	await expect(page.getByText('Archived example')).toHaveCount(0);
	await mark('!hide');
	await expect(page.getByText('Hidden by moderators')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Show post' })).toHaveCount(0);
});
