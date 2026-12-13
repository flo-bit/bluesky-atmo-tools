import type { StoredPost, Post } from './db';
import type { Origins } from './bookmarks';
import { collections, scope } from './scope';

export const fields = [
	'in',
	'provider',
	'acted',
	'before',
	'from',
	'mentions',
	'domain',
	'url',
	'tag',
	'lang',
	'has',
	'is',
	'since',
	'until',
	'likes',
	'reposts',
	'replies'
] as const;
export type Field = (typeof fields)[number];
export const orders = [
	'Newest',
	'Oldest',
	'Most liked',
	'Most reposted',
	'Most replies',
	'Latest interaction'
] as const;
export type Order = (typeof orders)[number];
export type Filter = { field: Field; value: string; negative: boolean; raw: string };
export const media = ['media', 'image', 'video', 'link', 'quote'] as const;
export const tokens = (input: string) => input.matchAll(/(?:[^\s"]+|"[^"]*(?:"|$))+/gu);
const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
function knownLanguage(code: string) {
	try {
		return /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(code) && !!languageNames.of(code);
	} catch {
		return false;
	}
}
export function fold(value: string) {
	return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
export function parse(input: string) {
	const filters: Filter[] = [];
	const words: string[] = [];
	// Keep quoted operators, negated phrases and unfinished quoted text intact.
	for (const [raw] of tokens(input)) {
		const token = raw.replace(/^(-?)#(?=[\p{L}\p{N}_-]+$)/u, '$1tag:');
		const match = /^(-?)([a-z]+):([^\s"]+)$/i.exec(token);
		if (match) {
			const field = match[2].toLowerCase() as Field;
			let value = fold(match[3]).replace(/^[@#]/, '');
			if (field === 'domain') value = value.replace(/^https?:\/\//, '').split('/')[0];
			const valid =
				fields.includes(field) &&
				value &&
				(field !== 'in' || (!match[1] && collections.some((s) => s === value))) &&
				(field !== 'provider' ||
					(!match[1] && ['bluesky', 'eurosky', 'blacksky'].includes(value))) &&
				(field !== 'has' || media.some((m) => m === value)) &&
				(field !== 'is' || value === 'reply') &&
				(field !== 'domain' || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value)) &&
				(field !== 'lang' || knownLanguage(value)) &&
				(!['from', 'mentions'].includes(field) ||
					/^(?:did:[a-z]+:[\w.:%-]+|[a-z0-9-]+(?:\.[a-z0-9-]+)*)$/.test(value)) &&
				(!['likes', 'reposts', 'replies'].includes(field) || /^\d+$/.test(value)) &&
				(!['since', 'until', 'acted', 'before'].includes(field) ||
					(/^\d{4}-\d\d-\d\d$/.test(value) &&
						Number.isFinite(Date.parse(value)) &&
						new Date(value).toISOString().startsWith(value)));
			if (valid) {
				filters.push({ field, value, negative: !!match[1], raw });
				continue;
			}
		}
		words.push(raw);
	}
	return { words, filters };
}

// Keep only search fields in the worker. Media blobs and full posts stay in IndexedDB.
export function indexPost(
	post: Post & Partial<Pick<StoredPost, 'sources' | 'activity'>>,
	origins?: Origins
) {
	const record = post.record as {
		text?: string;
		createdAt?: string;
		reply?: unknown;
		langs?: string[];
		tags?: string[];
		facets?: { features?: { uri?: string; tag?: string; did?: string }[] }[];
	};
	const text = typeof record?.text === 'string' ? record.text : '';
	const embed = post.embed;
	const item = embed?.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed;
	const quote =
		embed?.$type === 'app.bsky.embed.recordWithMedia#view'
			? embed.record.record
			: embed?.$type === 'app.bsky.embed.record#view'
				? embed.record
				: null;
	const quoted = quote?.$type === 'app.bsky.embed.record#viewRecord' ? quote : null;
	const images =
		item?.$type === 'app.bsky.embed.images#view'
			? item.images
			: item?.$type === 'app.bsky.embed.gallery#view'
				? item.items
				: [];
	const alt =
		item?.$type === 'app.bsky.embed.video#view'
			? item.alt
			: images.map((image) => ('alt' in image ? image.alt : '')).join(' ');
	const external = item?.$type === 'app.bsky.embed.external#view' ? item.external : null;
	const features = Array.isArray(record?.facets)
		? record.facets.flatMap((f) => f?.features ?? [])
		: [];
	const urls = [
		external?.uri,
		...features.map((f) => f?.uri),
		...(text.match(/https?:\/\/[^\s]+/gi) ?? [])
	].filter((u): u is string => typeof u === 'string');
	const domains = urls.flatMap((url) => {
		try {
			return [new URL(url).hostname];
		} catch {
			return [];
		}
	});
	const has = [
		images.length ? 'image' : '',
		item?.$type === 'app.bsky.embed.video#view' ? 'video' : '',
		urls.length ? 'link' : '',
		quote ? 'quote' : ''
	];
	const tags = [
		...(Array.isArray(record?.tags) ? record.tags : []),
		...features.map((f) => f?.tag),
		...(text.match(/#[\p{L}\p{M}\p{N}_-]+/gu) ?? [])
	]
		.filter((x): x is string => typeof x === 'string')
		.map((t) => fold(t.replace(/^#/, '')));
	return {
		uri: post.uri,
		sources: post.sources,
		activity: post.activity,
		origins,
		author: post.author.did,
		handle: fold(post.author.handle),
		name: fold(post.author.displayName ?? ''),
		content: fold(
			[
				text,
				post.author.displayName,
				post.author.handle,
				alt,
				external?.title,
				external?.description,
				...urls,
				(quoted?.value as { text?: string })?.text,
				quoted?.author.handle,
				...tags.map((t) => '#' + t)
			].join('\n')
		),
		mentions: [
			...new Set([
				...Array.from(text.matchAll(/(?:^|[^\p{L}\p{N}_@])@([a-z0-9][a-z0-9.-]*)/giu), (m) =>
					m[1].toLowerCase().replace(/\.+$/, '')
				),
				...features.flatMap((f) => (typeof f?.did === 'string' ? [f.did] : []))
			])
		],
		urls: urls.map(fold),
		domains,
		tags,
		has,
		reply: !!record?.reply,
		langs: Array.isArray(record?.langs) ? record.langs.map((l) => String(l).toLowerCase()) : [],
		date: Date.parse(record?.createdAt ?? post.indexedAt) || 0,
		likes: post.likeCount ?? 0,
		reposts: post.repostCount ?? 0,
		replies: post.replyCount ?? 0
	};
}
export type Entry = ReturnType<typeof indexPost> & { body?: string };

// A short handle means its complete first label, never a substring or suffix.
function handleMatches(handle: string, value: string) {
	return handle === value || (!value.includes('.') && handle.startsWith(value + '.'));
}
function check(
	{ field, value }: Filter,
	did: string,
	authors: ReadonlyMap<string, string>,
	following: ReadonlySet<string>
): (entry: Entry) => boolean {
	switch (field) {
		case 'in':
		case 'provider':
		case 'acted':
		case 'before':
			throw Error('Scope filter');
		case 'from':
			if (value === 'following') return (p) => following.has(p.author);
			return (p) =>
				value === 'me' ? p.author === did : p.author === value || handleMatches(p.handle, value);
		case 'mentions':
			return (p) =>
				p.mentions.some((m) =>
					value === 'me' ? m === did : m === value || handleMatches(authors.get(m) ?? m, value)
				);
		case 'url':
			return (p) => p.urls.includes(value);
		case 'domain':
			return (p) => p.domains.some((d) => d === value || d.endsWith('.' + value));
		case 'tag':
			return (p) => p.tags.includes(value);
		case 'lang':
			return (p) => p.langs.some((l) => l === value || l.startsWith(value + '-'));
		case 'has':
			if (value === 'media') return (p) => p.has.includes('image') || p.has.includes('video');
			return (p) => p.has.includes(value);
		case 'is':
			return (p) => p.reply;
		case 'since': {
			const date = Date.parse(value);
			return (p) => p.date >= date;
		}
		case 'until': {
			const date = Date.parse(value);
			return (p) => p.date < date;
		}
		default: {
			const n = Number(value);
			return (p) => p[field] >= n;
		}
	}
}
export function predicate(
	q: string,
	did: string,
	authors: ReadonlyMap<string, string>,
	following: ReadonlySet<string> = new Set(),
	scoped = false
) {
	const { words, filters } = parse(q);
	const groups = new Map<string, ((p: Entry) => boolean)[]>();
	const predicates = words.map((word) => {
		const neg = word.startsWith('-') && word.length > 1;
		const term = fold((neg ? word.slice(1) : word).replace(/^"|"$/g, ''));
		return (p: Entry) => neg !== p.content.includes(term);
	});
	const selection = scope(filters);
	if (!scoped) predicates.push(selection.accepts);
	for (const f of filters) {
		if (f.field === 'in' || f.field === 'provider') continue;
		if (f.field === 'acted' || f.field === 'before') {
			const edge = Date.parse(f.value);
			predicates.push((p) => {
				const t = selection.interaction(p);
				return t !== undefined && f.negative !== (f.field === 'acted' ? t >= edge : t < edge);
			});
			continue;
		}
		const test = check(f, did, authors, following);
		if (f.negative) predicates.push((p) => !test(p));
		else if (['from', 'domain', 'url', 'tag', 'lang', 'mentions'].includes(f.field)) {
			const list = groups.get(f.field) ?? [];
			list.push(test);
			groups.set(f.field, list);
		} else predicates.push(test);
	}
	for (const group of groups.values()) predicates.push((p) => group.some((test) => test(p)));
	return (p: Entry) => {
		for (const test of predicates) if (!test(p)) return false;
		return true;
	};
}
export function compare(order: Order, q = '') {
	const interaction = scope(parse(q).filters).interaction;
	const dates = new Map<Entry, number>();
	function latest(p: Entry) {
		let value = dates.get(p);
		if (value === undefined) {
			value = interaction(p) ?? -Infinity;
			dates.set(p, value);
		}
		return value;
	}
	const score = (p: Entry) =>
		order === 'Latest interaction'
			? latest(p)
			: order === 'Most liked'
				? p.likes
				: order === 'Most reposted'
					? p.reposts
					: order === 'Most replies'
						? p.replies
						: order === 'Oldest'
							? -p.date
							: p.date;
	return (a: Entry, b: Entry) =>
		score(b) - score(a) || b.date - a.date || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0);
}
export function search(entries: Iterable<Entry>, q: string, did: string, order: Order) {
	const all = Array.from(entries);
	const authors = new Map(all.map((entry) => [entry.author, entry.handle]));
	return all.filter(predicate(q, did, authors)).sort(compare(order, q));
}
