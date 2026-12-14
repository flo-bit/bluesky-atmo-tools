<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { dev } from '$app/env';
	import { LoginForm, Button } from '@atmo-dev/kit';
	import { authorized, loginScopes } from './bookmarks';
	import { auth } from './auth';
	import { readLink } from './search-link';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	const searchPage = () => import('./Search.svelte');
	const { user } = auth;
	let demo = $state(false);
	const incoming =
		typeof location === 'undefined' ? undefined : readLink(location.hash, location.search);
	let signedOut = $state(false);
	let bookmarks = $state(true);
	let unavailable = $state(false);
	let previous: string | null = null;
	let changing = $state(false);
	onMount(() => {
		const params = new URLSearchParams(location.search);
		demo = dev && location.hostname === '127.0.0.1' && params.has('demo');
		if (incoming?.sensitive && location.pathname !== '/oauth/callback') {
			const target = demo ? (params.has('fail') ? '/search?demo&fail' : '/search?demo') : '/search';
			void goto(resolve(target), { shallow: true, replace: true });
		}
		if (demo) return;
		const stop = user.subscribe((u) => {
			if (previous && previous !== u.did) {
				changing = true;
				location.replace('/');
			}
			// A later login in another tab must not inherit this tab's private link.
			if (!u.did && !u.isInitializing) signedOut = true;
			previous = u.did;
		});
		auth.init().catch(() => {
			unavailable = true;
		});
		return stop;
	});
	async function login(identifier: string) {
		try {
			const sensitive = incoming?.sensitive || readLink(location.hash, location.search).sensitive;
			await auth.login(identifier, {
				scope: bookmarks ? loginScopes : ['atproto'],
				// Default searches can be private after login. Never put terms in OAuth state.
				returnTo: sensitive && bookmarks ? '/search#source=bookmarks' : '/search'
			});
		} catch {
			throw new Error('Could not start sign-in. Check your handle and connection.');
		}
	}
</script>

<svelte:window
	onpageshow={(e) => {
		if (e.persisted) location.reload();
	}}
/>
{#if changing}<main class="welcome" role="status">Updating account…</main>
{:else if demo || $user.did}
	{#key demo ? 'demo' : `${$user.did}:${authorized($user.did, $user.permissions).join()}`}
		{#await searchPage()}
			<main class="welcome"><p role="status">Opening search…</p></main>
		{:then module}
			<module.default
				initial={signedOut && incoming?.sensitive ? readLink('', '') : incoming}
				{demo}
				session={$user}
			/>
		{:catch}
			<main class="welcome"><Button onclick={() => location.reload()}>Reload search</Button></main>
		{/await}
	{/key}
{:else}
	<main class="welcome">
		<div class="intro">
			<div class="wordmark">
				<img src="/icon.svg" width="40" height="40" alt="" />bluesky.atmo.tools
			</div>
			<h1>Find that post <span>again.</span></h1>
			<p>Search your Bluesky history in this browser.</p>
			{#if unavailable}
				<p role="alert">Can’t open this browser’s storage. Allow site data and try again.</p>
				<Button onclick={() => location.reload()}>Retry</Button>
			{:else}
				<!-- Rendered while auth initializes too, hidden, so the layout doesn't jump. -->
				<LoginForm
					{login}
					showHeader={false}
					showApps={false}
					class={$user.isInitializing ? 'pending' : undefined}
					inert={$user.isInitializing}
				/>
				{#if $user.authorizationError}<p class="notice" role="alert">
						Sign-in didn’t finish. Try again or uncheck bookmarks for public history only.
					</p>{/if}
				<label class="privacy" class:pending={$user.isInitializing} inert={$user.isInitializing}>
					<input type="checkbox" bind:checked={bookmarks} />Sync bookmarks from Bluesky, Eurosky and
					Blacksky (read-only).
				</label>
			{/if}
		</div>
	</main>
{/if}
