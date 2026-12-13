import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { Archive, type Post } from '../src/lib/db';
import { demoDid, fixture } from '../src/lib/fixtures';
import type { Open, Request, Response } from '../src/lib/index.worker';
import { terms } from '../src/lib/similarity';

const encode = vi.hoisted(() =>
	vi.fn((text: string) => new Float32Array([text === 'unknown' ? 0 : 1]))
);
vi.mock('../src/lib/potion', () => ({ loadPotion: async () => encode }));

it('separates hard constraints from optional words without losing raw phrases', () => {
	expect(
		terms('in:likes "night train" -bus tickets -"low fare" from:mina since:2026-03-19')
	).toEqual({
		constraints: 'in:likes from:mina since:2026-03-19 "night train" -bus -"low fare"',
		text: 'tickets'
	});
});

it('limits candidates to the live projection, invalidates updated labels and drops old account seeds', async () => {
	vi.stubGlobal('onmessage', null);
	await import('../src/lib/index.worker');
	const open = globalThis.onmessage as unknown as (event: { data: Open }) => void;
	vi.unstubAllGlobals();
	const db = new Archive(crypto.randomUUID());
	const signal = new AbortController().signal;
	const liked = Array.from(
		{ length: 29 },
		(_, i) => ({ ...fixture(0), uri: `${fixture(0).uri}x${i}` }) as Post
	);
	const warned = {
		...fixture(1),
		embed: { record: { author: { labels: [{ val: '!warn' }] } } }
	} as unknown as Post;
	const hidden = { ...fixture(3), labels: [{ val: '!hide' }] } as Post;
	await db.save('likes', [...liked, warned, hidden], signal);
	await db.save('bookmarks', [fixture(13), liked[0]], signal);
	const view = async (archive: string, source: Open['source'], did = demoDid) => {
		const { port1, port2 } = new MessageChannel();
		const messages: Response[] = [];
		port1.onmessage = ({ data }) => messages.push(data);
		open({ data: { archive, did, source, port: port2 } });
		port1.postMessage({ type: 'model', id: 1, enabled: true, download: false } satisfies Request);
		await vi.waitFor(() => {
			expect(messages).toContainEqual({ type: 'ready' });
			expect(messages).toContainEqual({ type: 'model', ready: true, id: 1 });
		});
		let id = 1;
		async function search(q: string, seed?: string, limit = 25, displayedId?: number) {
			port1.postMessage({
				type: 'search',
				q,
				order: 'Newest',
				seed,
				id: ++id,
				limit,
				displayedId
			} satisfies Request);
			return vi.waitFor(() => {
				const result = messages.find((m) => m.type === 'results' && m.id === id);
				if (result?.type !== 'results') throw Error('No results');
				return result;
			});
		}
		return { search, messages };
	};
	const archive = db.name.slice('atmo-'.length);
	const privateView = await view(archive, 'all');
	const privatePage = await privateView.search('in:bookmarks midnight', fixture(13).uri);
	expect(privatePage.posts.map((p) => p.uri)).toEqual([liked[0].uri]);
	encode.mockClear();
	const publicView = await view(archive, 'public');
	expect((await publicView.search('unknown')).canTry).toBe(false);
	expect((await publicView.search('coffee', fixture(13).uri)).total).toBe(0);
	const first = await publicView.search('transport', '');
	expect(first.total).toBe(29);
	const more = await publicView.search('transport', '', 50, first.id);
	expect(more.offset).toBe(25);
	expect(new Set([...first.posts, ...more.posts].map((p) => p.uri)).size).toBe(29);
	expect(JSON.stringify(encode.mock.calls)).not.toMatch(/midnight ferry|secondhand|lost:/);
	expect(JSON.stringify(publicView.messages)).not.toMatch(/midnight ferry|bookmarkOrigins/);
	await db.save('likes', [{ ...liked[1], labels: hidden.labels }], signal);
	await vi.waitFor(() =>
		expect(publicView.messages.at(-1)).toMatchObject({ type: 'results', total: 28, offset: 0 })
	);
	const other = await view(crypto.randomUUID(), 'public', fixture(1).author.did);
	expect((await other.search('transport', liked[0].uri)).total).toBe(0);
	db.close();
});
