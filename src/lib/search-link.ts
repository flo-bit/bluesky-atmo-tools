import { parse } from './query';
import { collections, scope } from './scope';

// Both generations of links can include a source. Never turn a private
// legacy context into a public URL just because q also contains an in:.
export function readLink(hash: string, search: string) {
	const params = new URLSearchParams(hash.slice(1));
	const legacy = new URLSearchParams(search);
	const text = params.get('q') ?? legacy.get('q') ?? '';
	const source = collections.find((s) => s === (params.get('source') ?? legacy.get('source')));
	const selection = scope(parse(text).filters);
	const q = source && !selection.explicit.length ? `in:${source} ${text}`.trim() : text;
	const sensitive =
		selection.private ||
		[params, legacy].some(
			(p) =>
				p.getAll('source').includes('bookmarks') ||
				p.getAll('q').some((value) => scope(parse(value).filters).private)
		);
	return {
		q,
		sensitive,
		sort: params.get('sort') ?? legacy.get('sort')
	};
}
