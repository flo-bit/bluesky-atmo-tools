import { compare, fold, parse, predicate, type Entry, type Order } from './query';
import { scope } from './scope';

export const groups = ['from', 'mentions', 'domain', 'tag', 'url', 'lang'] as const;
export type Group = (typeof groups)[number];

// Most sorts are query independent. Interaction order depends on which
// memberships are in scope. Cache only a few ordered subsets, not text queries.
export class Collection {
	rows = new Map<string, Entry>();
	authors = new Map<string, string>();
	#activityKey = '';
	#privateOnly = 0;
	#bookmarked = 0;
	// The inclusive projection shares compact documents with the public view.
	// Count its bookmark extension separately so a handful of private rows
	// cannot evict an otherwise reusable 100k public index on every switch.
	reusable(capacity: number) {
		return this.rows.size - this.#privateOnly <= capacity && this.#bookmarked <= capacity;
	}
	#subsets = new Map<string, Entry[]>();
	get count() {
		return this.#last?.count ?? 0;
	}
	#orders = new Map<Order, Entry[]>();
	#last?: {
		q: string;
		order: Order;
		hits: Entry[];
		count: number;
		following?: ReadonlySet<string>;
	};
	#handles = new Map<string, string>();
	constructor(readonly did: string) {}
	put(entry: Entry) {
		const previous = this.rows.get(entry.uri);
		if (previous?.sources?.includes('bookmarks')) {
			this.#bookmarked--;
			if (previous.sources.length === 1) this.#privateOnly--;
		}
		if (entry.sources?.includes('bookmarks')) {
			this.#bookmarked++;
			if (entry.sources.length === 1) this.#privateOnly++;
		}
		this.rows.set(entry.uri, entry);
		this.authors.set(entry.author, entry.handle);
		this.#handles.set(entry.handle, entry.name);
		this.#subsets.clear();
		this.#orders.clear();
		this.#last = undefined;
	}
	find(q: string, order: Order, following?: ReadonlySet<string>) {
		if (this.#last?.q === q && this.#last.order === order && this.#last.following === following)
			return this.#last.hits;
		const { filters, words } = parse(q);
		const selection = scope(filters);
		const key = JSON.stringify([order, selection.explicit, selection.providers]);
		if (order === 'Latest interaction') {
			if (key !== this.#activityKey) this.#orders.delete(order);
			this.#activityKey = key;
		}
		let sorted = this.#orders.get(order);
		if (!sorted) {
			sorted = Array.from(this.rows.values()).sort(compare(order, q));
			this.#orders.set(order, sorted);
		}
		let subset = sorted;
		if (this.#privateOnly || selection.explicit.length || selection.providers.length) {
			const cached = this.#subsets.get(key);
			if (cached) subset = cached;
			else {
				subset = sorted.filter(selection.accepts);
				if (this.#subsets.size >= 4) this.#subsets.delete(this.#subsets.keys().next().value!);
				this.#subsets.set(key, subset);
			}
		}
		const remaining = filters.filter((f) => f.field !== 'in' && f.field !== 'provider');
		const hits =
			words.length || remaining.length
				? subset.filter(predicate(q, this.did, this.authors, following, true))
				: subset;
		this.#last = { q, order, hits, count: subset.length, following };
		return hits;
	}
	suggest(field: Group, q: string, context = '') {
		const selection = scope(parse(context).filters);
		const scoped = this.#privateOnly || selection.explicit.length || selection.providers.length;
		const term = fold(q.trim().replace(/^[@#]/, ''));

		const prefix = new Set<string>(),
			other = new Set<string>();
		const add = (value: string, name = '') => {
			if (value.startsWith(term)) prefix.add(value);
			else if (other.size < 6 && (value.includes(term) || name.includes(term))) other.add(value);
		};
		if (!scoped && field === 'from') {
			for (const [handle, name] of this.#handles) {
				add(handle, name);
				if (prefix.size >= 6) break;
			}
		} else
			for (const entry of this.rows.values()) {
				if (scoped && !selection.accepts(entry)) continue;
				if (field === 'from') {
					add(entry.handle, entry.name);
					if (prefix.size >= 6) break;
					continue;
				}
				const values =
					field === 'mentions'
						? entry.mentions
						: field === 'domain'
							? entry.domains
							: field === 'tag'
								? entry.tags
								: field === 'lang'
									? entry.langs
									: entry.urls;
				for (const value of values) {
					if (field === 'mentions') {
						const handle = this.authors.get(value) ?? value;
						add(handle, this.#handles.get(handle));
					} else add(value);
				}
				if (prefix.size >= 6) break;
			}
		return [...prefix, ...other].slice(0, 6);
	}
}
