import { createAtprotoBrowserAuth } from '@svelte-atproto/oauth/browser';
import { browser, dev } from '$app/env';

import { declaredScopes } from './bookmarks';
export const origin = 'https://bluesky.atmo.tools';
export const auth = createAtprotoBrowserAuth({
	origin,
	redirectPath: '/oauth/callback',
	scope: declaredScopes,
	devPort: browser && dev ? Number(location.port) : undefined
});
