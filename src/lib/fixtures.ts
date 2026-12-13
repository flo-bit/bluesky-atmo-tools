import type { Archive, Post, Source } from './db';
import type { Provider } from './bookmarks';

export const demoDid = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const authors = [
	['June Park', 'june'],
	['Mina Kim', 'mina'],
	['Theo Martin', 'theo'],
	['Nina Silva', 'nina'],
	['Sam Rivers', 'sam'],
	['Ari Bell', 'ari'],
	['Robin Fox', 'robin']
];
const samples: [number, string, Source[], string?][] = [
	[
		1,
		'The night train to the coast has a tiny library in the dining car. Borrow a book in Lisbon, leave it in Porto. 🚆',
		['likes', 'bookmarks'],
		'link'
	],
	[
		2,
		'A field guide to getting lost: turn off the map, follow the river, stop for coffee. Repeat as needed.',
		['likes', 'reposts']
	],
	[
		3,
		'Finally finished the little pocket map of independent bookshops! Each dot is a shop someone recommended here. #maps',
		['likes', 'bookmarks', 'reposts'],
		'map'
	],
	[0, 'What’s the best thing you’ve found at a secondhand bookshop?', ['posts']],
	[
		4,
		'A pressed fern from 1974, tucked inside a guide to night trains. Still looking for the owner.',
		['likes', 'replies'],
		'reply'
	],
	[
		5,
		'Turns out you can make a very good iced coffee with a jam jar and a little patience.',
		['likes', 'bookmarks']
	],
	[
		1,
		'Changing trains in Zürich? There’s a swimming spot five minutes from the station.',
		['likes', 'reposts']
	],
	[
		2,
		'This is the typography reference I was talking about, @june.example.com. The chapter about wayfinding is gold.',
		['bookmarks', 'replies'],
		'reply'
	],
	[
		0,
		'One of those quiet mornings where the whole city sounds like bicycle bells.',
		['posts', 'bookmarks']
	],
	[
		3,
		'Three days on the coast with a sketchbook, no plans, no signal. #travel',
		['reposts', 'likes'],
		'video'
	],
	[
		0,
		'Yes! I took the night train last summer. The café opens just before sunrise.',
		['posts'],
		'reply'
	],
	[
		5,
		'A handwritten recipe for lemon cake, in a very serious book about bridges.',
		['replies'],
		'reply'
	],
	[
		1,
		'Two hours to spare in Lisbon: walk uphill until you find the blue tiles.',
		['likes', 'bookmarks']
	],
	[6, 'The midnight ferry has a reading room. Bring a thermos of coffee. #ferries', ['bookmarks']],
	[4, 'A train station with a rooftop garden. Worth missing a connection for.', ['reposts']]
];
export function fixture(i: number): Post {
	const [author, text, , kind] = samples[i];
	const [displayName, name] = authors[author];
	const did = author === 0 ? demoDid : `did:plc:${String.fromCharCode(97 + author).repeat(24)}`;
	const createdAt = new Date(Date.UTC(2026, 10, 26 - i * 9, 13)).toISOString();
	const embed =
		kind === 'link'
			? {
					$type: 'app.bsky.embed.external#view',
					external: {
						uri: 'https://example.com/rail',
						title: 'A slow route through Portugal',
						description: 'An illustrated rail guide, from Lisbon to Porto.'
					}
				}
			: kind === 'map'
				? {
						$type: 'app.bsky.embed.images#view',
						images: [
							{
								thumb: '/map.svg',
								fullsize: '/map.svg',
								alt: 'Blue city map with bookshops along the river',
								aspectRatio: { width: 720, height: 280 }
							}
						]
					}
				: kind === 'video'
					? {
							$type: 'app.bsky.embed.video#view',
							alt: 'Sample video',
							aspectRatio: { width: 480, height: 270 },
							playlist: `${globalThis.location?.origin ?? 'http://127.0.0.1'}/demo/clip.m3u8`
						}
					: undefined;
	return {
		$type: 'app.bsky.feed.defs#postView',
		uri: `at://${did}/app.bsky.feed.post/demo${i}`,
		cid: 'demo',
		author: { did, displayName, handle: name + '.example.com' },
		record: { text, createdAt, langs: ['en'], reply: kind === 'reply' ? {} : undefined },
		indexedAt: createdAt,
		likeCount: [83, 16, 226, 9, 47, 334][i % 6],
		repostCount: i * 2 + 3,
		replyCount: i + 2,
		embed
	} as unknown as Post;
}
export async function seedBookmarks(db: Archive, provider: Provider, signal: AbortSignal) {
	const ids = { bluesky: [0, 2, 5, 7, 8, 12], eurosky: [0, 1, 7, 13], blacksky: [0, 2, 4] }[
		provider
	];
	const posts = ids.map(fixture);
	const dates = new Map(
		posts.map(({ uri }, i) => [
			uri,
			new Date(
				Date.UTC(2026, 11, 7 - i + (provider === 'eurosky' ? 3 : provider === 'blacksky' ? 6 : 0))
			).toISOString()
		])
	);
	await db.save('bookmarks', posts, signal, undefined, { bookmarks: { provider, dates } });
}
export async function seed(db: Archive, source: Source, signal: AbortSignal) {
	if (source === 'bookmarks') return;
	await db.save(
		source,
		samples.flatMap((s, i) => (s[2].includes(source) ? [fixture(i)] : [])),
		signal,
		undefined,
		{
			dates:
				source === 'likes' || source === 'reposts'
					? Object.fromEntries(
							samples.map((_, i) => [
								fixture(i).uri,
								Date.UTC(2026, 11, source === 'likes' ? i + 1 : i + 5)
							])
						)
					: undefined
		}
	);
}
