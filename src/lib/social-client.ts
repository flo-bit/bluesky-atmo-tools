import {
	parsePreferredSocialClient,
	socialClientInfo,
	type PreferredSocialClient
} from '@atmo-dev/kit/social';

const key = 'bluesky.atmo.tools:social-client';
export const atmo = 'https://atmo.social';

export function clientName(client: PreferredSocialClient) {
	if (client.client !== 'custom') return socialClientInfo(client).label;
	return new URL(client.customUrl).host;
}

export function loadClient(): PreferredSocialClient {
	try {
		const saved = parsePreferredSocialClient(JSON.parse(localStorage.getItem(key) ?? 'null'));
		if (saved) return saved;
	} catch {
		// Storage may be disabled or contain a previous, invalid value.
	}
	return { client: 'bluesky' };
}

export function saveClient(client: PreferredSocialClient) {
	try {
		localStorage.setItem(key, JSON.stringify(client));
		return true;
	} catch {
		return false;
	}
}
