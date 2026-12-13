import type { Archive, Checkpoint } from './db';

export type PublicCollection = 'likes' | 'posts' | 'reposts';
export type ActivityRecord = {
	uri: string;
	value: { subject?: { uri?: string }; createdAt?: unknown };
};
export type Snapshot = Record<PublicCollection, ActivityRecord[]>;
export type BulkPage = {
	source: `bulk:${PublicCollection}:${number}`;
	json: string;
	last: boolean;
};
export type Packed = Record<PublicCollection, string[]>;
export type Bootstrap = (signal: AbortSignal) => Promise<Packed | null>;

// The worker gets only the public identifiers, never the OAuth client or session.
export function bootstrap(did: string, pds: string): Bootstrap {
	return async (signal) => {
		const limit = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
		limit.throwIfAborted();
		const worker = new Worker(new URL('./repo.worker.ts', import.meta.url), { type: 'module' });
		try {
			return await new Promise<Packed | null>((resolve) => {
				limit.addEventListener('abort', () => resolve(null), { once: true });
				worker.onerror = worker.onmessageerror = () => resolve(null);
				worker.onmessage = ({ data }) => resolve(data);
				worker.postMessage({ did, pds: new URL(pds).origin });
			});
		} finally {
			worker.terminate();
		}
	};
}

const pageKey = (source: PublicCollection, index: number) => `bulk:${source}:${index}` as const;
export async function bulkPage(db: Archive, source: PublicCollection, index: number) {
	const row = await db.meta.get(pageKey(source, index));
	if (row && 'json' in row) {
		const records: ActivityRecord[] = JSON.parse(row.json);
		return { ...row, records };
	}
}
export function discard(db: Archive, source: PublicCollection) {
	return db.meta.where('source').startsWith(`bulk:${source}:`).delete();
}

// Called under the existing account lock after publishing a real PDS first page.
// A single attempt serves all cold collections. Never move a checkpoint beyond
// unhydrated records. Retain the opaque PDS cursor as a recovery route.
export async function prepare(
	db: Archive,
	source: PublicCollection,
	state: Checkpoint,
	keys: string[],
	load: Bootstrap,
	signal: AbortSignal
) {
	if (state.cursor && !(await db.meta.get('$bootstrap'))) {
		// Reserve before the request, even if a tab closes during a large download.
		await db.meta.put({ source: '$bootstrap' });
		const snapshot = await load(signal).catch(() => null);
		signal.throwIfAborted();
		const pages: BulkPage[] = [];
		if (snapshot) {
			for (const name of ['likes', 'posts', 'reposts'] as const) {
				if (name !== source && (await db.checkpoint(name)).head !== undefined) continue;
				const list = snapshot[name];
				for (const [i, json] of list.entries())
					pages.push({ source: pageKey(name, i), json, last: i === list.length - 1 });
			}
		}
		await db.transaction('rw', db.meta, async () => {
			if (pages.length) await db.meta.bulkPut(pages);
			signal.throwIfAborted();
		});
	}
	const first = await bulkPage(db, source, 0);
	if (!first) return;
	if (
		!state.cursor ||
		keys.length !== first.records.length ||
		first.records.some((r, i) => r.uri !== keys[i])
	) {
		await discard(db, source);
		return;
	}
	signal.throwIfAborted();
	await db.transaction('rw', db.meta, async () => {
		await db.meta.delete(first.source);
		await db.meta.put({ ...state, bulk: 1 });
		signal.throwIfAborted();
	});
	state.bulk = 1;
}
