import { json } from '@sveltejs/kit';
import { auth, origin } from '../../lib/auth';
export const prerender = true;
export const GET = () =>
	json({
		...auth.metadata,
		client_name: 'bluesky.atmo.tools',
		client_uri: origin,
		logo_uri: origin + '/icon.png'
	});
