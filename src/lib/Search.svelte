<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Icon, Button } from '@atmo-dev/kit';
	import { Settings } from '@sketchyicons/svelte';
	import type { UserState } from '@svelte-atproto/oauth/browser';
	import { auth } from './auth';
	import { providers, providerNames, authorized, loginScopes, allBookmarks } from './bookmarks';
	import { hasScopes } from '@svelte-atproto/oauth/permissions';
	import { isProvider } from './auto-sync';
	import { collections, scope, labels, publicSources } from './scope';
	import { readLink } from './search-link';
	import { orders, parse, type Order } from './query';
	import { Library } from './library.svelte';
	import SearchBox from './SearchBox.svelte';
	import { readFollowing } from './following';
	import Result from './Result.svelte';
	import ClientSetting from './ClientSetting.svelte';
	import { loadClient } from './social-client';
	import { highlight } from './highlight';
	let {
		session,
		demo,
		initial
	}: { session: UserState; demo: boolean; initial?: ReturnType<typeof readLink> } = $props();
	const link = untrack(() => initial ?? readLink(location.hash, location.search));
	const legacy = new URLSearchParams(location.search);
	const library = new Library();
	let socialClient = $state(loadClient());
	// App keys the component by DID and effective grants. Decide privacy before
	// the very first search, navigation or recent-history effect can run.
	const connected = untrack(() =>
		demo ? providers : authorized(session.did, session.permissions)
	);
	let include = $state(untrack(() => !demo && connected.length > 0));
	const start = scope(parse(link.q).filters);
	const initialPrivate = untrack(() => link.sensitive || (include && !start.explicit.length));
	let sensitive = $state(initialPrivate);
	let applied = $state(initialPrivate ? '' : link.q);
	let order = $state<Order>(orders.find((o) => o === link.sort) ?? 'Newest');
	let q = $state(link.q);
	const parsed = $derived(parse(q));
	const selection = $derived(scope(parsed.filters));
	const useDefault = $derived(include && !selection.explicit.length && !selection.providers.length);
	const privateView = $derived(useDefault || selection.private);
	const effective = $derived(
		useDefault ? collections.map((s) => 'in:' + s).join(' ') + ' ' + q : q
	);
	const services = $derived(
		selection.providers.length
			? providers.filter((p) => selection.providers.includes(p))
			: providers
	);
	const statuses = $derived([
		...selection.selected.flatMap((s) => (s === 'bookmarks' ? [] : [library.coverage[s]])),
		...(selection.selected.includes('replies') ? [library.coverage.posts] : []),
		...(privateView
			? services.filter((p) => connected.includes(p)).map((p) => library.coverage[p])
			: [])
	]);
	const missingAccess = $derived(privateView && services.some((p) => !connected.includes(p)));
	const failed = $derived(
		[...publicSources, ...connected].filter((job) => library.coverage[job] === 'unavailable')
	);
	let following = $state.raw<string[]>();
	const needsFollowing = $derived(
		parsed.filters.some((f) => f.field === 'from' && f.value === 'following')
	);
	const phase = $derived(
		library.storage
			? 'storage'
			: library.opening || (library.updating && (!needsFollowing || following))
				? 'opening'
				: statuses.some((s) => !s || s === 'checking' || s === 'paused')
					? 'syncing'
					: statuses.some((s) => s === 'partial' || s === 'unavailable')
						? 'partial'
						: 'done'
	);
	let recents = $state.raw<string[]>([]);
	let lookup = $state<'idle' | 'loading' | 'failed'>('idle');
	let pending: AbortController | undefined;
	let push = false;
	let input = $state<HTMLInputElement>();
	let content: HTMLDivElement;
	let visible = $state(!document.hidden);
	let settings = $state(location.pathname === '/settings');
	let online = $state(navigator.onLine);
	let reopen = $state(0);
	let accountError = $state('');
	let handle = $state('');
	let busy = $state(false);
	let limit = $state(25);
	const modelKey = untrack(() => (demo ? 'demo-semantic-search' : 'semantic-search'));
	// undefined is exact search. An empty seed uses the query, otherwise only
	// the URI crosses the worker channel. Never replace the draft or its URL.
	let seed = $state<string>();
	let previousLimit = 25;
	let previousScroll = 0;
	let restoreScroll = $state<number>();
	let back = $state<HTMLButtonElement>();
	function similar(uri = '') {
		if (seed === undefined) {
			previousLimit = limit;
			previousScroll = window.scrollY;
		}
		seed = uri;
		limit = 25;
		window.scrollTo(0, 0);
	}
	function exact() {
		if (seed === undefined) return;
		seed = undefined;
		limit = previousLimit;
		restoreScroll = previousScroll;
	}
	function resetMode() {
		seed = undefined;
		restoreScroll = undefined;
	}
	function enable(value: boolean) {
		if (!value) exact();
		library.setModel(value, value);
		try {
			localStorage.setItem(modelKey, value ? 'on' : 'off');
		} catch {
			/* Tab only. */
		}
	}
	function preferenceChanged(event: StorageEvent) {
		if (event.storageArea !== localStorage || (event.key !== modelKey && event.key !== null))
			return;
		if (event.newValue !== 'on') exact();
		library.setModel(event.newValue === 'on');
	}
	const result = $derived(
		(needsFollowing && !following) || library.result?.privateView !== privateView
			? undefined
			: library.result
	);
	async function loadFollowing() {
		if (following || pending) return;
		const controller = new AbortController();
		pending = controller;
		lookup = 'loading';
		try {
			let ids: string[];
			if (import.meta.env.DEV && demo) {
				const { fixture } = await import('./fixtures');
				ids = [fixture(0).author.did, fixture(2).author.did];
			} else if (session.did && online) ids = await readFollowing(session.did, controller.signal);
			else throw Error('Offline');
			if (!controller.signal.aborted) {
				following = ids;
				lookup = 'idle';
			}
		} catch {
			if (!controller.signal.aborted) lookup = 'failed';
		} finally {
			if (pending === controller) pending = undefined;
		}
	}
	function cancelLookup() {
		pending?.abort();
		pending = undefined;
		lookup = 'idle';
	}
	$effect(() => {
		if (sensitive || privateView) recents = [];
		return cancelLookup;
	});
	$effect(() => {
		if (!needsFollowing) cancelLookup();
	});
	const returnTo = $derived.by(() => {
		const p = new SvelteURLSearchParams();
		if (!sensitive && !privateView) {
			if (applied.trim()) p.set('q', applied.trim());
			if (order !== 'Newest') p.set('sort', order);
		}
		const hash = p.size ? '#' + p : '';
		if (demo) return `/search?demo${legacy.has('fail') ? '&fail' : ''}${hash}` as const;
		return p.size ? (`/search#${p}` as const) : '/search';
	});
	$effect(() => {
		const target = returnTo;
		const replace = !push;
		push = false;
		if (location.pathname + location.search + location.hash !== target)
			void goto(resolve(target), { shallow: true, replace });
	});
	function change(value: string, commit = false, undoOrRedo = false) {
		resetMode();
		const hadFollowing = needsFollowing;
		const wasPrivate = privateView || sensitive || undoOrRedo;
		const next = scope(parse(value).filters);
		const changedScope =
			next.explicit.join() !== selection.explicit.join() ||
			next.providers.join() !== selection.providers.join();
		// Inline editing can transiently turn in:bookmarks into plain text. Keep
		// the whole draft off the URL and out of recents until it is cleared.
		// On an explicit switch back to public collections discard its words.
		if (commit && wasPrivate && changedScope && !next.private && (!include || next.explicit.length))
			value = next.explicit.map((s) => `in:${s}`).join(' ');
		q = value;
		sensitive = privateView || (!!value && wasPrivate);
		push = commit && !sensitive && value.trim() !== applied.trim();
		if (sensitive) applied = '';
		else if (commit || !value) applied = value;
		limit = 25;
		window.scrollTo(0, 0);
		if (commit && !hadFollowing && needsFollowing) void loadFollowing();
	}
	function forget(query: string) {
		recents = recents.filter((r) => r.toLowerCase() !== query.toLowerCase());
	}
	function submit(value: string) {
		const query = value.trim();
		change(query, true);
		if (query && query === q && !sensitive && !privateView) {
			forget(query);
			recents = [query, ...recents].slice(0, 3);
		}
		if (needsFollowing) void loadFollowing();
	}
	function restore() {
		resetMode();
		push = false;
		const state = readLink(location.hash, location.search);
		order = orders.find((o) => o === state.sort) ?? 'Newest';
		q = state.q;
		sensitive = state.sensitive || privateView;
		applied = sensitive ? '' : q;
		if (sensitive) void goto(resolve(returnTo), { shallow: true, replace: true });
		limit = 25;
	}
	function byAuthor(handle: string) {
		change(
			[
				...parsed.filters.filter((f) => f.field !== 'from').map((f) => f.raw),
				'from:' + handle,
				...parsed.words
			].join(' '),
			true
		);
		window.scrollTo(0, 0);
	}
	async function account(action: () => Promise<void>) {
		busy = true;
		accountError = '';
		try {
			await action();
		} catch {
			accountError = 'Could not finish. Check your connection and try again.';
		} finally {
			busy = false;
		}
	}
	function logout() {
		if (demo) location.replace('/');
		else void account(() => auth.logoutAll());
	}
	function connect() {
		void account(async () => {
			const { permissions, did } = session;
			if (!did || permissions.did !== did) throw Error('Account changed');
			// Incremental authorization is a no-op on a covering grant. Reconnect
			// explicitly in that case, or when the old request history is unknown.
			if (!permissions.requestedScope || hasScopes(permissions.grantedScope, allBookmarks))
				await auth.login(did, { scope: loginScopes, returnTo: '/search' });
			else await auth.requestPermissions(allBookmarks, { returnTo: '/search' });
		});
	}
	const incomplete = $derived(phase !== 'done' || missingAccess || !online || result?.incomplete);
	function preference(v: boolean) {
		resetMode();
		const clear = !v && privateView;
		include = v;
		if (clear) change('');
		sensitive = privateView || (sensitive && !!q);
		if (sensitive) applied = '';
		limit = 25;
	}
	function keys(e: KeyboardEvent) {
		if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
		if (e.key === 'Escape') {
			if (settings) settings = false;
			else if (seed !== undefined) exact();
			else if (document.activeElement === input) change('');
			return;
		}
		if (
			e.key === '/' &&
			!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
		) {
			e.preventDefault();
			input?.focus();
			input?.select();
		}
	}
	onMount(() => {
		try {
			if (localStorage.getItem(modelKey) === 'on') library.setModel(true);
		} catch {
			/* Default off. */
		}
		if (!demo && session.authorizationError) {
			accountError = 'Access wasn’t fully granted. Your saved history is still here.';
			settings = true;
		}
		const did = session.did;
		if (!demo && did && online)
			void import('@svelte-atproto/oauth/bsky')
				.then(({ getDetailedProfile }) => getDetailedProfile({ did }))
				.then((profile) => {
					if (profile) handle = '@' + profile.handle;
				})
				.catch(() => {});
		return () => library.destroy();
	});
	$effect(() => {
		void reopen;
		limit = 25;
		return library.open(session, demo, privateView);
	});
	$effect(() => {
		if (visible && online) return untrack(() => library.watch(session, demo, legacy.has('fail')));
	});
	$effect(() => {
		if (!needsFollowing || following)
			library.search(effective.trim(), order, limit, needsFollowing ? following : undefined, seed);
	});
	$effect(() => {
		if (result && seed === undefined) return highlight(content, parsed.words);
	});
	$effect(() => {
		if (library.model === 'error') exact();
	});
	$effect(() => {
		back?.focus({ preventScroll: true });
	});
	$effect(() => {
		if (result && restoreScroll !== undefined && seed === undefined) {
			window.scrollTo(0, restoreScroll);
			restoreScroll = undefined;
		}
	});
</script>

<svelte:document onvisibilitychange={() => (visible = !document.hidden)} />
<svelte:window
	onstorage={preferenceChanged}
	onkeydown={keys}
	onpopstate={restore}
	ononline={() => (online = true)}
	onoffline={() => (online = false)}
/>
<main class="archive">
	<header class="top">
		<div class="wordmark">
			<img src="/icon.svg" width="32" height="32" alt="" />bluesky.atmo.tools
		</div>
		<button
			class="tool"
			aria-label="Account and storage"
			title="Settings"
			aria-expanded={settings}
			onclick={() => (settings = !settings)}
		>
			{#if demo}Demo{/if}<Icon img={Settings} />
		</button>
	</header>
	{#if settings}<section class="account">
			<b>{demo ? 'Demo · @june.example.com' : handle || session.did}</b>
			<ClientSetting bind:client={socialClient} />
			<div>
				<label class="flex items-center gap-2 font-semibold">
					<input
						type="checkbox"
						aria-describedby="semantic-info"
						checked={library.model !== 'off'}
						onchange={(e) => enable(e.currentTarget.checked)}
					/> Semantic search
				</label>
				<p id="semantic-info" role="status">
					Find posts by meaning. Runs on your device.
					{#if library.model === 'loading'}Loading model…{:else if library.model === 'ready'}Ready.{:else if library.model === 'error'}Couldn’t
						load the model. Check your connection and storage.{:else}31 MB download from Hugging
						Face.{/if}
				</p>
				{#if library.model === 'error'}<Button
						size="sm"
						variant="secondary"
						onclick={() => enable(true)}
					>
						Retry download
					</Button>{/if}
			</div>
			<p>Signing out keeps your history on this device. Clear site data to remove it.</p>
			{#if !demo && connected.length < providers.length}
				<p>Sync bookmarks from Bluesky, Eurosky and Blacksky (read-only).</p>
				<Button size="sm" disabled={!online || busy} onclick={connect}>Connect bookmarks</Button>
			{/if}
			{#if online}{#each failed as job (job)}<Button
						size="sm"
						variant="secondary"
						onclick={() => library.retry?.(job)}
					>
						Retry {isProvider(job) ? providerNames[job] : labels[job]}
					</Button>{/each}{/if}
			<Button size="sm" variant="secondary" loading={busy} onclick={logout}>
				{demo ? 'Exit demo' : 'Sign out of all accounts'}
			</Button>
		</section>{/if}
	{#if accountError}<p class="notice" role="alert">{accountError}</p>{/if}
	<h1 class="sr-only">Search your Bluesky history</h1>
	<div class="controls">
		<SearchBox
			{effective}
			{include}
			{preference}
			{library}
			text={q}
			bind:input
			{change}
			{submit}
			recents={sensitive || privateView ? [] : recents}
			{forget}
		/>
	</div>
	{#if needsFollowing && !following}
		<div class="notice" role="status">
			{#if lookup === 'loading'}Loading people you follow…{:else if !online && !demo}Go online to
				load people you follow.{:else}{lookup === 'failed'
					? 'Could not load everyone you follow.'
					: 'Following needs your public follow list.'}
				<button onclick={loadFollowing}>
					{lookup === 'failed' ? 'Retry' : 'Load following'}
				</button>{/if}
		</div>
	{/if}
	<div class="summary">
		<span role="status">
			{#if phase !== 'storage' && !(needsFollowing && !following)}
				{#if seed !== undefined}{seed ? 'Similar posts' : 'Semantic matches'}{#if !result}…{:else}
						· {result.total.toLocaleString()}{/if}
				{:else if !result}Searching…{:else if !result.total && incomplete}No local matches{:else if result.total}{result.total.toLocaleString()}
					{result.total === 1 ? 'post' : 'posts'}{/if}
			{/if}
			{#if online && result?.total && q.trim() && phase === 'partial'}
				· Partial results{/if}
			{#if online && (phase === 'opening' || phase === 'syncing')}<span
					class="activity"
					aria-label="Updating history"
					title="Updating history"
				>
					…
				</span>{/if}
		</span>
		{#if seed !== undefined}
			<button class="ml-auto font-semibold min-h-11" bind:this={back} onclick={exact}>
				Back to exact search
			</button>
		{:else}<select aria-label="Sort posts" bind:value={order}>
				{#each orders as o (o)}<option>{o}</option>{/each}
			</select>{/if}
	</div>
	{#if phase === 'storage'}<div role="alert" class="notice">
			Can’t read local data. Check storage access. <button onclick={() => reopen++}>Retry</button>
		</div>
	{:else if !online}<p class="notice" role="status">Offline · Saved posts only</p>
	{:else if missingAccess && !settings && (!result?.total || selection.private)}<p
			class="notice"
			role="status"
		>
			Some bookmarks may be missing. <button onclick={() => (settings = true)}>
				Bookmark access
			</button>
		</p>
	{:else if !result?.total && result && !needsFollowing && !library.storage}
		{#if phase === 'partial'}<p role="status" class="notice">Some history is unavailable.</p>
		{/if}
	{/if}
	{#if result?.incomplete}<p class="notice" role="status">Some saved posts can’t be read.</p>{/if}
	<div bind:this={content}>
		{#if result}
			{#each result.posts as post (post.uri)}
				<svelte:boundary>
					<Result
						{post}
						{socialClient}
						similar={library.model === 'ready' && result.eligible?.includes(post.uri)
							? () => similar(post.uri)
							: undefined}
						signedIn={demo || !!session.did}
						refine={byAuthor}
					/>{#snippet failed()}<p>Preview unavailable.</p>{/snippet}
				</svelte:boundary>
			{:else}
				{@const offer =
					seed === undefined &&
					result.canTry &&
					library.model === 'ready' &&
					!library.opening &&
					!library.updating &&
					!library.storage}
				{#if !incomplete || offer}<div class="empty">
						{#if seed !== undefined}<b>No similar posts</b>{:else if !incomplete && q}<b>
								No matches in {selection.selected.length === 1
									? labels[selection.selected[0]].toLowerCase()
									: 'your history'}
							</b>{:else if !incomplete}<b>
								No posts
								{online ? 'yet' : 'saved here'}
							</b>{/if}
						{#if offer}<Button variant="secondary" onclick={() => similar()}>
								Try semantic search
							</Button>{/if}
					</div>{/if}
			{/each}
			{#if result.total > limit}<Button
					class="w-full my-4"
					variant="secondary"
					onclick={() => (limit += 25)}
				>
					Show more
				</Button>{/if}
		{/if}
	</div>
</main>
