// Highlight existing text nodes without rewriting post markup, facets or links.
export function highlight(root: HTMLElement, words: string[]) {
	if (!globalThis.CSS?.highlights || !globalThis.Highlight) return;
	const terms = words
		.filter((w) => !w.startsWith('-'))
		.map((w) => w.replace(/^"|"$/g, '').toLowerCase())
		.filter(Boolean);
	if (!terms.length) return;
	const matches = new Highlight();
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node && matches.size < 500; node = walker.nextNode()) {
		const raw = node.nodeValue ?? '';
		const text = raw.toLowerCase();
		if (raw.length !== text.length) continue;
		for (const term of terms) {
			for (
				let i = text.indexOf(term);
				i !== -1 && matches.size < 500;
				i = text.indexOf(term, i + term.length)
			) {
				const range = new Range();
				range.setStart(node, i);
				range.setEnd(node, i + term.length);
				matches.add(range);
			}
		}
	}
	CSS.highlights.set('search-match', matches);
	return () => {
		CSS.highlights.delete('search-match');
	};
}
