import { collections, labels } from './scope';
import { providers, providerNames } from './bookmarks';
import { parse, tokens } from './query';
import { groups } from './collection';
import { browserLanguage, languageName, LANGUAGES } from './languages';

const filters = [
	['from', 'From…'],
	['mentions', 'Mentioning…'],
	['since', 'Since…'],
	['until', 'Until…'],
	['lang', 'In language…'],
	['domain', 'Linking to…']
] as const;
const extras = [
	['acted', 'Acted since…'],
	['before', 'Acted before…'],
	['likes', 'Min. likes…'],
	['reposts', 'Min. reposts…'],
	['replies', 'Min. replies…'],
	['tag', 'Hashtag…'],
	['url', 'Exact URL…']
] as const;
const extraToggles = [
	['has:image', 'With images'],
	['has:link', 'With links'],
	['has:quote', 'With quotes']
] as const;
const toggles = [
	['from:me', 'From you', 'from:following'],
	['from:following', 'Following', 'from:me'],
	['has:media', 'With media', 'has:video'],
	['has:video', 'With video', 'has:media'],
	['is:reply', 'Replies', '-is:reply'],
	['-is:reply', 'No replies', 'is:reply']
] as const;
export type IconKey =
	| (typeof filters | typeof extras | typeof toggles | typeof extraToggles)[number][0]
	| 'phrase'
	| 'exclude';
export type Row = {
	kind: 'more' | 'scope' | 'filter' | 'toggle' | 'recent' | 'value' | 'date';
	label: string;
	insert: string;
	icon?: IconKey;
	detail?: string;
	on?: boolean;
};

export function queryParts(text: string) {
	const parts: { text: string; filter: boolean }[] = [];
	let from = 0;
	for (const match of tokens(text)) {
		if (!parse(match[0]).filters.length) continue;
		if (match.index > from) parts.push({ text: text.slice(from, match.index), filter: false });
		parts.push({ text: match[0], filter: true });
		from = match.index + match[0].length;
	}
	if (from < text.length) parts.push({ text: text.slice(from), filter: false });
	return parts;
}
export function tokenAt(text: string, caret: number) {
	for (const match of tokens(text)) {
		const start = match.index,
			end = start + match[0].length;
		if (start <= caret && caret <= end) return { token: match[0], start, end };
	}
	return { token: '', start: caret, end: caret };
}
export function replaceToken(
	text: string,
	at: ReturnType<typeof tokenAt>,
	value: string,
	open = false
) {
	let before = text.slice(0, at.start),
		right = text.slice(at.end);
	if (!open) {
		// A second pick shouldn't quietly duplicate a filter. The shorthand
		// people values also follow the same rules as their quick toggles.
		const selected = parse(value).filters[0];
		const opposite = toggles.find((t) => t[0] === value)?.[2];
		function withoutDuplicate(part: string) {
			return part
				.replace(/(?:[^\s"]+|"[^"]*(?:"|$))+/gu, (token) => {
					const other = parse(token).filters[0];
					return canonical(token) === opposite ||
						(selected &&
							other &&
							selected.field === other.field &&
							selected.negative === other.negative &&
							selected.value === other.value)
						? ''
						: token;
				})
				.trim();
		}
		before = withoutDuplicate(before);
		if (before) before += ' ';
		right = withoutDuplicate(right);
	}
	const left = before + value + (open ? '' : ' ');
	return { text: left + (open ? right : right.trimStart()), caret: left.length };
}
function canonical(token: string) {
	return token.toLowerCase().replace(/^(-?from:)@/, '$1');
}
export function toggle(text: string, token: string) {
	const opposite = toggles.find((t) => t[0] === token)?.[2];
	const parts = Array.from(tokens(text), (m) => m[0]);
	const on = parts.some((t) => canonical(t) === token);
	const retain = parts.filter((t) => canonical(t) !== token && (on || canonical(t) !== opposite));
	if (!on) retain.push(token);
	return retain.length ? retain.join(' ') + ' ' : '';
}
export function typedValue(token: string) {
	const match = /^(-?)(?:([a-z]+):|([#@]))([^\s"]*)$/i.exec(token);
	if (!match) return;
	const name = match[2]?.toLowerCase() ?? (match[3] === '#' ? 'tag' : 'from');
	const field = groups.find((g) => g === name);
	return {
		name,
		field,
		prefix: match[1] + name + ':',
		value: match[4].replace(/^[@#]/, '').toLowerCase()
	};
}
export function daysAgo(days: number, now = new Date()) {
	return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
}
export function options(
	text: string,
	token: string,
	history: string[],
	local: string[],
	more = false
): Row[] {
	const lower = token.toLowerCase();
	const typed = typedValue(token);
	if (typed && typed.name !== 'is' && typed.name !== 'has') {
		const { name, prefix, value } = typed;
		const rows: Row[] = [];
		function add(item: string, label: string, detail?: string) {
			rows.push({ kind: 'value', label, detail, insert: prefix + item });
		}
		if (name === 'in' && !prefix.startsWith('-')) {
			for (const s of collections)
				if (s.startsWith(value)) add(s, labels[s], s === 'bookmarks' ? 'Private' : undefined);
		} else if (name === 'provider' && !prefix.startsWith('-')) {
			for (const p of providers) if (p.startsWith(value)) add(p, providerNames[p], 'Bookmarks');
		} else if (['since', 'until', 'acted', 'before'].includes(name)) {
			if (name === 'since')
				for (const [span, n] of [
					['week', 7],
					['month', 30],
					['year', 365]
				] as const) {
					const day = daysAgo(n);
					if (day.startsWith(value)) add(day, `Past ${span}`, day);
				}
			rows.push({ kind: 'date', label: 'Pick a date…', insert: prefix });
		} else if (name === 'lang') {
			for (const code of new Set([browserLanguage(), ...LANGUAGES])) {
				const label = languageName(code);
				if (code.startsWith(value) || label.toLowerCase().startsWith(value)) add(code, label, code);
				if (rows.length === 8) break;
			}
		} else if (typed.field) {
			const person = name === 'from' || name === 'mentions';
			if (person && 'me'.startsWith(value)) add('me', 'You');
			if (name === 'from' && 'following'.startsWith(value)) add('following', 'People you follow');
			for (const item of local)
				add(item, (person && !item.startsWith('did:') ? '@' : name === 'tag' ? '#' : '') + item);
		}
		return rows;
	}
	const start = text.trim().toLowerCase();
	const rows: Row[] = more
		? [{ kind: 'more', label: '‹ Back', insert: '' }]
		: history
				.filter((q) => q.toLowerCase().startsWith(start) && q.toLowerCase() !== start)
				.slice(0, 3)
				.map((q) => ({ kind: 'recent', label: q, insert: q }));
	if (lower.length === 1 || lower === '-') return rows;
	const neg = lower.startsWith('-');
	if (!lower && !more) rows.push({ kind: 'scope', label: 'In…', insert: 'in:' });
	else if (lower && 'in:'.startsWith(lower) && !typed)
		rows.push({ kind: 'filter', label: 'In…', insert: 'in:' });
	else if (lower && 'provider:'.startsWith(lower) && !typed)
		rows.push({ kind: 'filter', label: 'Bookmark provider…', insert: 'provider:' });
	for (const [name, label] of more ? extras : lower ? [...filters, ...extras] : filters) {
		const insert = (neg ? '-' : '') + name + ':';
		if (insert.startsWith(lower) && !typed)
			rows.push({
				kind: 'filter',
				label: neg ? 'Not ' + label.toLowerCase() : label,
				icon: name,
				insert
			});
	}
	if (more)
		rows.push(
			{ kind: 'filter', label: 'Exact phrase', insert: '""', icon: 'phrase' },
			{ kind: 'filter', label: 'Exclude…', insert: '-', icon: 'exclude' }
		);
	const selected = new Set(Array.from(tokens(text), (m) => canonical(m[0])));
	for (const [insert, label] of more
		? extraToggles
		: lower
			? [...toggles, ...extraToggles]
			: toggles)
		if (insert.startsWith(lower))
			rows.push({ kind: 'toggle', label, insert, icon: insert, on: selected.has(insert) });
	if (!lower && !more) rows.push({ kind: 'more', label: 'More…', insert: '' });
	if (local.length && text === token) {
		for (const handle of local.slice(0, 3))
			rows.push({ kind: 'value', label: '@' + handle, insert: 'from:' + handle, icon: 'from' });
	}
	return rows;
}
