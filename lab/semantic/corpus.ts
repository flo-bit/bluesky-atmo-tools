import { indexPost } from '../../src/lib/query';
import type { Post } from '../../src/lib/db';

// Each row fixes a query, one intended memory, and four related but wrong memories.
// Targets are interleaved by date below. No labels are passed to retrieval.
const rows = {
	exact: [
		[
			'ceramic fox',
			'The ceramic fox survived six house moves. Its tail broke today.',
			'A ceramic sink for the new kitchen',
			'Fox tracks by our back door',
			'The fox stole my running shoe',
			'Finally joined a ceramic painting club'
		],
		[
			'night train Vienna',
			'Booked the night train to Vienna for the solstice.',
			'Night train delays again in Brussels',
			'Vienna by bike at night',
			'The train museum in Vienna is tiny',
			'A night in my favourite Austrian hotel'
		],
		[
			'pistachio croissant',
			'My breakfast was a pistachio croissant the size of my head.',
			'Pistachio ice cream in December',
			'Croissant dough wants colder butter',
			'How green should pistachio paste be?',
			'A gull stole my last croissant'
		],
		[
			'library ladder',
			'Installed a rolling library ladder in our hallway.',
			'New lending library for tools',
			'Borrowed a ladder to pick pears',
			'Library renovation update: shelves due soon',
			'Never stand on the top of a ladder'
		],
		[
			'red lighthouse fog',
			'Only the top of the red lighthouse showed through the fog.',
			'A lighthouse keeper with a red bicycle',
			'Fog warning for the coast',
			'Fog makes every red traffic light enormous',
			'Climbing the lighthouse on a clear day'
		],
		[
			'tiny compiler',
			'My tiny compiler now prints useful errors.',
			'Compiler update broke our builds',
			'A tiny keyboard for travel',
			'A tiny patch for the parser',
			'Wrote about compiler diagnostics'
		],
		[
			'marble cake',
			'Grandma used orange zest in her marble cake.',
			'Marble floors are too cold',
			'Bake the cake upside down',
			'Orange cake for my birthday',
			'New marble run for the kids'
		],
		[
			'purple umbrella',
			'Found a purple umbrella on the tram.',
			'Purple lightning over the bay',
			'Lost my yellow umbrella again',
			'Umbrella repair stall near the station',
			'Purple rain on repeat tonight'
		]
	],
	name: [
		[
			'Ada Wren',
			'Ada Wren designed the posters for our folk festival.',
			'Ada taught me to knit',
			'A wren built a nest in the mailbox',
			'Wren Hall hosts the folk festival',
			'Ada Lovelace reading group tonight'
		],
		[
			'Milo Chen',
			'Milo Chen won the downhill race by a second.',
			'Milo the cat is home',
			'Chen family dumplings for lunch',
			'Racing down Milo Hill',
			'Lin Chen opens a new gallery'
		],
		[
			'Café Aurora',
			'Café Aurora serves soup until midnight.',
			'Aurora forecast looks good',
			'Café with a resident parrot',
			'Hotel Aurora has no vacancies',
			'A café for night owls'
		],
		[
			'Oona',
			'Oona lent me a canoe for the lake survey.',
			'Borrowed a canoe from the club',
			'Una and I went swimming',
			'Lakeside survey crew needs volunteers',
			'Oona painted my bedroom ceiling blue'
		],
		[
			'Nordlicht',
			'Nordlicht released a beautiful live album today.',
			'Nordlicht ferry leaves at nine',
			'An album of northern lights photos',
			'The live music tent collapsed',
			'Nordlicht tickets for sale'
		],
		[
			'Jun Park',
			'Jun Park made the best documentary about urban bees.',
			'Jun is filming a short',
			'Park benches need repainting',
			'Jun and Hana adopted a cat',
			'Bees at the park this morning'
		],
		[
			'Rivergate',
			'Rivergate cinema reopens with silent films.',
			'Rivergate bridge works next week',
			'Saw a film at the old cinema',
			'Rivergate council election results',
			'Houses for rent near Rivergate'
		],
		[
			'Lumi Labs',
			'Lumi Labs just shipped a pocket microscope.',
			'Lumi is my new foster puppy',
			'Biology labs open on Saturdays',
			'Microscope slides from the attic',
			'Pocket gadgets from Nova Labs'
		]
	],
	paraphrase: [
		[
			'bicycle theft',
			'Someone stole my bike outside the bakery this morning.',
			'Our bicycle lane finally got swept',
			'Car theft is down this year',
			'Fresh rolls before the morning commute',
			'My bike needs a bigger basket'
		],
		[
			'cheap airfare',
			'Scored a flight to Madrid for twenty euros!',
			'Cheap hotel near the airport',
			'Airfare refund still pending',
			'Twenty reasons to visit Madrid',
			'Turbulence all the way home'
		],
		[
			'dog scared fireworks',
			'Our puppy hid under the couch during the New Year explosions.',
			'Scared of heights but tried climbing',
			'Fireworks show moved to the beach',
			'Dog training starts on Tuesday',
			'The puppy is asleep in my lap'
		],
		[
			'broken refrigerator',
			'All my milk went sour because the fridge stopped cooling.',
			'Broken glass in the kitchen',
			'Refrigerator magnets from Rome',
			'Milk delivery is back',
			'Cooling off with a swim'
		],
		[
			'infant insomnia',
			'Our newborn kept us awake all night again.',
			'New infant car seat rules',
			'A book about insomnia in adulthood',
			'Stayed awake for the meteor shower',
			'First smile from the little one'
		],
		[
			'lost luggage',
			'My suitcase never came off the baggage carousel in Oslo.',
			'Lost my keys in Oslo',
			'New luggage for our trip',
			'A carousel ride at the fair',
			'My suitcase barely fits the overhead bin'
		],
		[
			'ocean pollution',
			'Volunteers removed three tonnes of plastic from the beach.',
			'Ocean waves are getting taller',
			'Air pollution warning downtown',
			'Beach volleyball after work',
			'We stopped buying plastic bottles'
		],
		[
			'home purchase',
			'We finally bought our first house after renting for a decade.',
			'Home cooking with friends',
			'Purchase receipts are in the drawer',
			'The house needs new windows',
			'Renting a van for the weekend'
		]
	],
	noisy: [
		[
			'that post about making coffee without electricity',
			'Camping tip: crank the grinder by hand and use a stovetop espresso pot.',
			'Coffee without milk tastes better',
			'Electricity bill doubled this month',
			'Making tea over a campfire',
			'Post office closed without warning'
		],
		[
			'train thing where you can sleep',
			'The new sleeper carriage has private bunks and a shower.',
			'Train drivers deserve more sleep',
			'Sleep tracker thinks I am a robot',
			'A thing you can do on a train: knit',
			'The train station has a shower'
		],
		[
			'sourdoh starter help',
			'Revived my sourdough culture with rye flour after three weeks away.',
			'Starter motor gave up today',
			'Help wanted at the bakery',
			'A starter guide to fermenting cabbage',
			'First attempt at sourdough pizza'
		],
		[
			'python slow csv files fix',
			'Switching our Python importer to chunks cut CSV processing time in half.',
			'A slow walk through the woods',
			'CSV files on the desktop again',
			'My pet python finally ate',
			'Fix for corrupt files coming soon'
		],
		[
			'rain running shoes smell lol',
			'Newspaper inside wet trainers overnight gets rid of the stink.',
			'Running in the rain is fun',
			'New shoes for the marathon',
			'The smell of rain on hot streets',
			'Lol my shoes are different colours'
		],
		[
			'somebody mapped all the quiet places',
			'Made a city map of peaceful corners for sensory breaks.',
			'All my favourite places are closed',
			'Quiet please, recording in progress',
			'Mapped all the bus routes',
			'Somebody left a map at the cafe'
		],
		[
			'apple battery drama',
			'My phone dropped from 80 percent to dead after the iOS update.',
			'Apple pie for dinner',
			'Drama club auditions Friday',
			'Replaced the car battery',
			'Apple orchard closed for winter'
		],
		[
			'kinda like twitter but self hosted',
			'Running my own microblog server on a spare computer now.',
			'Hosted a dinner for ten',
			'Twitter archive finally downloaded',
			'Spare computer looking for a home',
			'Self care looks different for everyone'
		]
	],
	filter: [
		[
			'in:likes "night train" -delays',
			'Night train tickets are half price today.',
			'Night train delays cost me dinner',
			'Cheap train tickets for tomorrow',
			'I love the night train dining car',
			'Night train to Prague is sold out'
		],
		[
			'from:ravi garden',
			'Building a garden pond for frogs.',
			'Garden tools in the shed',
			'Garden party postponed',
			'My garden needs water',
			'Planning a garden wedding'
		],
		[
			'provider:eurosky hiking',
			'Hiking above the clouds at sunrise.',
			'Hiking boots for sale',
			'Hiking club picnic',
			'Hiking trails shut for winter',
			'Hiking with my grandparents'
		],
		[
			'lang:de fahrrad',
			'Mein Fahrrad steht noch am Bahnhof.',
			'Fahrrad is my favourite German word',
			'Radfahren macht Spaß',
			'Heute bleibt das Auto stehen',
			'A bike by the station'
		],
		[
			'since:2025-01-01 -bus delayed flight',
			'Our plane took off four hours late.',
			'Delayed flight and a bus ride',
			'Delayed train again',
			'Flight school starts tomorrow',
			'A bus to the airport'
		],
		[
			'in:reposts "blue moon"',
			'Played Blue Moon on a borrowed piano.',
			'Blue moon over the hills',
			'A blue guitar and a moon tattoo',
			'Blue Moon ice cream is back',
			'Photographing the moon tonight'
		],
		[
			'-"ice cream" frozen dessert',
			'Making mango sorbet for the heatwave.',
			'Frozen dessert or ice cream?',
			'Frozen pipes in the basement',
			'Chocolate dessert for two',
			'Ice cream sundae after lunch'
		],
		[
			'in:likes -from:tom cat rescue',
			'Adopted a kitten from the animal shelter yesterday.',
			'Tom runs a cat rescue',
			'Rescue boat launched',
			'My cat likes tuna',
			'Animal shelter fundraiser'
		]
	],
	German: [
		[
			'Zug Verspätung',
			'Der Zug nach Köln hat schon wieder Verspätung.',
			'Vier Stunden Verspätung am Flughafen',
			'Im Zug gibt es Kaffee',
			'Köln im Regen',
			'Die Bahn streikt morgen'
		],
		[
			'billige Unterkunft',
			'Ein günstiges Zimmer für die Nacht in Graz gefunden.',
			'Billige Kopfhörer klingen schlecht',
			'Unterkunft für Haustiere gesucht',
			'Das Zimmer ist zu kalt',
			'Die Nacht war kurz'
		],
		[
			'Schlüssel verloren',
			'Mein Schlüsselbund ist weg. Hat ihn jemand im Park gesehen?',
			'Schlüssel für die neue Wohnung',
			'Wir haben das Spiel verloren',
			'Heute im Park joggen',
			'Jemand hat meine Tasche gefunden'
		],
		[
			'baking bread',
			'Das erste selbst gebackene Brot ist fertig!',
			'Baking potatoes tonight',
			'Bread prices are rising',
			'Noch ein Stück Kuchen?',
			'Die Küche ist sauber'
		],
		[
			'Schnee Berge',
			'Frischer Schnee bedeckt die Berge hinter dem Dorf.',
			'Schnee in der Stadt',
			'Ich vermisse die Berge',
			'Die ersten Flocken fallen',
			'Das Dorf feiert heute'
		],
		[
			'Meer Urlaub',
			'Endlich Ferien am Strand mit der ganzen Familie.',
			'Das Meer ist heute ruhig',
			'Urlaub zu Hause',
			'Familie zu Besuch',
			'Der Strand ist voller Müll'
		],
		[
			'rent increase',
			'Schon wieder eine Mieterhöhung für unsere Wohnung.',
			'Rent a bike by the hour',
			'Price increase for train tickets',
			'Wohnung mit Balkon gesucht',
			'Unser Haus wird renoviert'
		],
		[
			'Bahnhof Buchladen',
			'Der Buchladen am Bahnhof verkauft jetzt auch Comics.',
			'Treffen am Bahnhof',
			'Neuer Buchladen im Viertel',
			'Comics für Kinder',
			'Ein Buch für die Reise'
		]
	]
};

export const cases = Object.entries(rows)
	.flatMap(([kind, group]) => group.map(([query, ...posts]) => ({ kind, query, posts })))
	.map(({ kind, query, posts }, i) => ({ kind, query, posts, target: i * 5 }));
const names = ['lea', 'tom', 'nico', 'june', 'kai', 'ravi', 'zoe', 'bea', 'maya', 'jo'];
export const viewer = 'did:example:lea';
function doc(text: string, id: number, kind: string) {
	const handle = names[id % names.length];
	const did = `did:example:${handle}`;
	const date = new Date(Date.UTC(2025, 0, 1) + ((id * 137) % 367) * 86400000).toISOString();
	const post = {
		uri: `at://${did}/app.bsky.feed.post/${id}`,
		author: { handle: `${handle}.example`, did },
		record: {
			text,
			createdAt: date,
			langs: [kind === 'German' || text.startsWith('Mein Fahrrad') ? 'de' : 'en']
		}
	} as unknown as Post;
	const entry = indexPost(
		{
			...post,
			sources: [id % 4 === 2 ? 'posts' : 'likes', id % 2 ? 'reposts' : 'replies', 'bookmarks']
		},
		id % 3 === 2 ? { eurosky: date } : { bluesky: date }
	);
	return { id, text, entry };
}
export function corpus(scale = false) {
	const all = cases.flatMap((c) => c.posts.map((text, i) => doc(text, c.target + i, c.kind)));
	if (scale) {
		const places = [
			'at the harbour',
			'after lunch',
			'in Berlin',
			'on the road',
			'last Friday',
			'at home',
			'in the rain',
			'in December',
			'with friends',
			'near the park'
		];
		const actions = [
			'We talked about',
			'I photographed',
			'Who remembers',
			'Reading about',
			'Can we save',
			'Still dreaming about',
			'We saw',
			'I wrote about',
			'I miss',
			'Look what happened to'
		];
		const subjects = all.filter((d) => d.id % 5).map((d) => d.text.toLowerCase());
		while (all.length < 10000) {
			const n = all.length - cases.length * 5;
			all.push(
				doc(
					`${actions[Math.floor(n / 1000)]} ${subjects[n % 100]} ${places[Math.floor(n / 100) % 10]}`,
					all.length,
					'scale'
				)
			);
		}
	}
	return all;
}
export type Doc = ReturnType<typeof doc>;
