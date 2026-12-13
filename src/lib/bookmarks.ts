import type { Post } from './db';
import { hasCapability, type PermissionSnapshot } from '@svelte-atproto/oauth/permissions';

// A wildcard audience is permission, not a routing instruction. Never accept a
// service URL, proxy, or method from a link, session scope or service response.
export const providers = ['bluesky', 'eurosky', 'blacksky'] as const;
export type Provider = (typeof providers)[number];
export const providerNames = {
	bluesky: 'Bluesky',
	eurosky: 'Eurosky',
	blacksky: 'Blacksky'
} as const;
const audiences = {
	bluesky: 'did:web:api.bsky.app#bsky_appview',
	eurosky: 'did:web:api.eurosky.network#bsky_appview',
	blacksky: 'did:web:api.blacksky.community#bsky_appview'
} as const;
const method = 'app.bsky.bookmark.getBookmarks';
export const allBookmarks = `rpc:${method}?aud=*`;
export const loginScopes = ['atproto', allBookmarks];
export function capability(provider: Provider) {
	return { type: 'rpc', lxm: method, aud: audiences[provider] } as const;
}
export function bookmarkScope(provider: Provider) {
	return `rpc:${method}?aud=${encodeURIComponent(audiences[provider])}`;
}
// Retain the old tokens in metadata so SDK incremental upgrades can conserve them.
export const declaredScopes = [...loginScopes, ...providers.map(bookmarkScope)];
export function canRead(provider: Provider, did: string, permissions: PermissionSnapshot) {
	if (permissions.did !== did || !hasCapability(permissions.grantedScope, capability(provider)))
		return false;
	const requested = permissions.requestedScope;
	if (requested)
		return requested.includes(allBookmarks) || requested.includes(bookmarkScope(provider));
	// The original client only requested Bluesky. A broad grant by itself isn't intent.
	return (
		provider === 'bluesky' &&
		permissions.grantedScope.some(
			(token) => !/(?:\*|%2a)/i.test(token) && hasCapability(token, capability(provider))
		)
	);
}
export function authorized(did: string | null, permissions: PermissionSnapshot) {
	return did ? providers.filter((provider) => canRead(provider, did, permissions)) : [];
}
// Keep the original v2 checkpoint for Bluesky. Provider cursors never mix.
export const checkpointKey = (provider: Provider) =>
	provider === 'bluesky' ? 'bookmarks' : (`bookmarks:${provider}` as const);
export type Origins = Partial<Record<Provider, string | null>>;
export type BookmarkBatch = { provider: Provider; dates: Map<Post['uri'], string | null> };
export type ProviderStatus =
	'connect' | 'synced' | 'unavailable' | 'partial' | 'offline' | 'paused';
