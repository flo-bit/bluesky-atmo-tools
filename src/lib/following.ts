import type { Post } from './db';

// Only called by an explicit user action. No archive, post, search string,
// credentials or referring page are passed to the public AppView.
export async function readFollowing(
	did: Post['author']['did'],
	signal: AbortSignal,
	request: typeof fetch = fetch
) {
	const ids = new Set<string>();
	const seen = new Set<string>();
	let cursor: string | undefined;
	do {
		signal.throwIfAborted();
		const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows');
		url.searchParams.set('actor', did);
		url.searchParams.set('limit', '100');
		if (cursor) url.searchParams.set('cursor', cursor);
		const res = await request(url, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			cache: 'no-store',
			redirect: 'error'
		});
		if (!res.ok) throw Error('Follow lookup failed');
		const page = await res.json();
		if (page.subject?.did !== did || !Array.isArray(page.follows))
			throw Error('Unexpected follow page');
		for (const actor of page.follows) {
			if (typeof actor?.did !== 'string' || !actor.did.startsWith('did:'))
				throw Error('Invalid follow');
			ids.add(actor.did);
		}
		cursor = page.cursor;
		if (cursor !== undefined) {
			if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw Error('Invalid cursor');
			seen.add(cursor);
		}
	} while (cursor);
	signal.throwIfAborted();
	return [...ids];
}
