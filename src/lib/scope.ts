import type { Source, Activity } from './db';
import type { Origins, Provider } from './bookmarks';
import type { Filter } from './query';

export const publicSources = ['likes', 'posts', 'reposts', 'replies'] as const;
export const collections = ['likes', 'bookmarks', 'posts', 'reposts', 'replies'] as const;
export const labels = {
	likes: 'Likes',
	posts: 'Posts',
	reposts: 'Reposts',
	replies: 'Replies to you',
	bookmarks: 'Bookmarks'
};
type Member = { sources?: Source[]; activity?: Activity; origins?: Origins };
export function scope(filters: Filter[]) {
	const explicit = collections.filter((s) =>
		filters.some((f) => f.field === 'in' && f.value === s)
	);
	const providers = filters.filter((f) => f.field === 'provider').map((f) => f.value as Provider);
	// provider: alone means bookmarks. With an explicit in: group it narrows
	// the union to posts also bookmarked on at least one of those services.
	const selected: readonly Source[] = explicit.length
		? explicit
		: providers.length
			? ['bookmarks']
			: publicSources;
	const accepts = (p: Member) =>
		(!p.sources || p.sources.some((s) => selected.includes(s))) &&
		(!providers.length || providers.some((id) => p.origins?.[id] !== undefined));
	function matches(p: Member) {
		return [...publicSources, 'bookmarks' as const].filter(
			(s) =>
				p.sources?.includes(s) && (selected.includes(s) || (s === 'bookmarks' && providers.length))
		);
	}
	function interaction(p: Member) {
		let latest = -Infinity;
		for (const s of selected) {
			if (!p.sources?.includes(s)) continue;
			if (s === 'likes' || s === 'reposts') latest = Math.max(latest, p.activity?.[s] ?? -Infinity);
			else if (s === 'bookmarks') {
				for (const [id, date] of Object.entries(p.origins ?? {})) {
					if (date && (!providers.length || providers.includes(id as Provider))) {
						const time = Date.parse(date);
						if (Number.isFinite(time)) latest = Math.max(latest, time);
					}
				}
			}
		}
		return Number.isFinite(latest) ? latest : undefined;
	}
	return {
		selected,
		explicit,
		providers,
		private: !!providers.length || selected.includes('bookmarks'),
		accepts,
		matches,
		interaction
	};
}
export function sourceChoices(explicit: Source[], providers: Provider[]) {
	const checked: Source[] = !explicit.length && providers.length ? ['bookmarks'] : explicit;
	return {
		checked,
		toggle(s: Source) {
			const sources = checked.includes(s) ? checked.filter((v) => v !== s) : [...checked, s];
			return { sources, providers: sources.length ? providers : [] };
		}
	};
}
