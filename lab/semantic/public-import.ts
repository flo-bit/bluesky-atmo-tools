import { readFile, writeFile, rename, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { download } from '../../src/lib/repo-fetch';
import { type PublicCollection, type Snapshot } from '../../src/lib/bootstrap';
import { usable, type Post, type Activity } from '../../src/lib/db';
import { cover } from '../../src/lib/moderation';
import { indexPost } from '../../src/lib/query';
import type { Doc } from './corpus';

const collections = ['posts', 'likes', 'reposts'] as const;
type Membership = { sources: PublicCollection[]; activity: Activity };
export function subjects(snapshot: Snapshot) {
	const members = new Map<string, Membership>();
	let invalid = 0;
	for (const source of collections) {
		for (const { uri, value } of snapshot[source]) {
			const key = source === 'posts' ? uri : value.subject?.uri;
			if (
				!key ||
				key.length > 300 ||
				!/^at:\/\/did:(plc|web):[a-zA-Z0-9._:%-]+\/app\.bsky\.feed\.post\/[a-zA-Z0-9._~:-]+$/.test(
					key
				)
			) {
				invalid++;
				continue;
			}
			const row: Membership = members.get(key) ?? { sources: [], activity: {} };
			if (!row.sources.includes(source)) row.sources.push(source);
			if (source !== 'posts' && typeof value.createdAt === 'string') {
				const date = Date.parse(value.createdAt);
				if (Number.isFinite(date))
					row.activity[source] = Math.max(row.activity[source] ?? -Infinity, date);
			}
			members.set(key, row);
		}
	}
	return { members, invalid };
}
export function project(uris: string[], members: Map<string, Membership>, posts: Post[]) {
	const missing = new Set(uris);
	let moderated = 0,
		empty = 0;
	const docs: Doc[] = [];
	for (const post of posts) {
		if (!usable(post) || !missing.has(post.uri) || !post.uri.startsWith(`at://${post.author.did}/`))
			continue;
		const membership = members.get(post.uri);
		if (!membership) continue;
		if (cover(post, false)) {
			moderated++;
			missing.delete(post.uri);
			continue;
		}
		try {
			const entry = indexPost({ ...post, ...membership });
			const body = (post.record as { text?: unknown }).text;
			const text = typeof body === 'string' ? body.trim() : '';
			// Keep media-only posts searchable through alt, quote or link text, not the author's name.
			const description = text || entry.content.split('\n').slice(3).join(' ').trim();
			if (!description) {
				empty++;
				missing.delete(post.uri);
				continue;
			}
			if (entry.content.length > 16384) continue;
			docs.push({ id: 0, text: description.slice(0, 2000), entry });
			missing.delete(post.uri);
		} catch {
			/* malformed view, count as missing */
		}
	}
	return { docs, missing: missing.size, moderated, empty };
}
async function hydrate(uris: string[]) {
	const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts');
	for (const uri of uris) url.searchParams.append('uris', uri);
	for (let attempt = 0; attempt < 3; attempt++) {
		const response = await fetch(url, {
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			redirect: 'error',
			signal: AbortSignal.timeout(20000),
			cache: 'no-store'
		}).catch(() => null);
		if (response?.ok) {
			const { posts } = await response.json();
			if (!Array.isArray(posts)) throw Error();
			return posts as Post[];
		}
		await response?.body?.cancel();
		if (response && response.status !== 429 && response.status < 500) break;
		const retry = Number(response?.headers.get('retry-after')) || 0;
		if (attempt === 2 || retry > 60) break;
		await delay(Math.max(retry, 5 * 2 ** attempt, response?.status === 429 ? 30 : 0) * 1000);
	}
	throw Error('Stopped hydration');
}
export async function collect(dir: string) {
	const path = (name: string) => `${dir}/${name}.json`;
	const account = JSON.parse(await readFile(path('config'), 'utf8'));
	async function keep<T>(key: string, load: () => Promise<T>): Promise<T> {
		if (await stat(path(key)).catch(() => null))
			return JSON.parse(await readFile(path(key), 'utf8'));
		const data = await load();
		await writeFile(path(key + '.partial'), JSON.stringify(data), { mode: 0o600, flag: 'wx' });
		await rename(path(key + '.partial'), path(key));
		return data;
	}
	const snapshot = await keep('snapshot', () => download(account, AbortSignal.timeout(60000)));
	if (snapshot.posts.some((p) => !p.uri.startsWith(`at://${account.did}/`))) throw Error();
	const { members, invalid } = subjects(snapshot);
	const ids = [...members.keys()].slice(0, 12500);
	const docs: Doc[] = [];
	const skipped = {
		missing: 0,
		moderated: 0,
		empty: 0,
		invalid,
		overLimit: members.size - ids.length
	};
	console.log(
		'Subjects',
		members.size,
		'records',
		collections.map((k) => snapshot[k].length)
	);
	let bytes = 0;
	for (let i = 0; i < ids.length; i += 25) {
		const uris = ids.slice(i, i + 25);
		const page = await keep(`page-${i}`, async () => {
			await delay(175);
			return project(uris, members, await hydrate(uris));
		});
		bytes += Buffer.byteLength(JSON.stringify(page));
		if (bytes > 64000000) throw Error();
		for (const doc of page.docs) {
			doc.id = docs.length;
			docs.push(doc);
		}
		skipped.missing += page.missing;
		skipped.moderated += page.moderated;
		skipped.empty += page.empty;
		if (i % 1000 === 0) console.log('Processed', i + uris.length);
	}
	const counts = collections.map(
		(source) => docs.filter((d) => d.entry.sources?.includes(source)).length
	);
	console.log(
		'Indexed',
		docs.length,
		'by source',
		counts,
		'authored replies',
		docs.filter((d) => d.entry.sources?.includes('posts') && d.entry.reply).length,
		'skips',
		skipped
	);
	await writeFile(path('public'), JSON.stringify({ viewer: account.did, docs }), {
		mode: 0o600,
		flag: 'wx'
	});
}
