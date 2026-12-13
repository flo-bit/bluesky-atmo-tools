// Archive snapshots don't include the viewer’s moderation preferences. Use the
// labels on rendered subjects, not an arbitrary recursive scan of the XRPC JSON.
const informational = new Set(['bot', 'pet', 'parody', 'satire', 'verified']);
const reasons = new Map([
	['!hide', 'Hidden by moderators'],
	['!no-unauthenticated', 'Sign in to view this post'],
	['!warn', 'Content warning'],
	['porn', 'Adult content'],
	['nsfw', 'Adult content'],
	['sexual', 'Sexually suggestive content'],
	['nudity', 'Nudity'],
	['graphic-media', 'Graphic media'],
	['gore', 'Graphic media'],
	['nsfl', 'Disturbing content'],
	['spam', 'Possible spam'],
	['impersonation', 'Possible impersonation']
]);

type Label = { val?: string; neg?: boolean; exp?: string };
type Subject = { labels?: Label[] | { values?: Label[] } };
type View = Subject & {
	$type?: string;
	author?: Subject;
	creator?: Subject;
	record?: View;
	value?: Subject;
	embed?: View;
	embeds?: View[];
};

export function cover(post: unknown, signedIn: boolean, now = Date.now()) {
	const warnings = new Set<string>();
	let hidden = '';
	function check(subject?: Subject) {
		const labels = subject?.labels;
		const list = Array.isArray(labels) ? labels : labels?.values;
		if (!Array.isArray(list)) return;
		for (const label of list) {
			if (!label || label.neg || (label.exp && Date.parse(label.exp) <= now)) continue;
			const value = label.val ?? '';
			if (informational.has(value) || (value === '!no-unauthenticated' && signedIn)) continue;
			const reason = reasons.get(value) ?? 'Moderation warning';
			if (value === '!hide' || value === '!no-unauthenticated') hidden = reason;
			else warnings.add(reason);
		}
	}
	const seen = new Set<View>();
	function inspect(view?: View) {
		if (!view || seen.has(view)) return;
		seen.add(view);
		check(view);
		check(view.author);
		check(view.creator);
		check(view.record);
		check(view.value);
		function quote(embed?: View) {
			// Kit also accepts older untyped recordWithMedia wrappers.
			const record = embed?.record;
			if (record)
				inspect(
					record.$type === 'app.bsky.embed.record#view' || (!record.author && record.record)
						? record.record
						: record
				);
		}
		quote(view.embed);
		if (Array.isArray(view.embeds)) for (const embed of view.embeds) quote(embed);
	}
	inspect(post as View);
	if (hidden) return { reason: hidden, locked: true };
	if (warnings.size) return { reason: [...warnings].join(' · '), locked: false };
}
