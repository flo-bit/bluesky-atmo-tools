import { expect, it } from 'vitest';
import { cover } from '../src/lib/moderation';
import { fixture } from '../src/lib/fixtures';
const post = fixture(1);
const cts = '2026-01-01T00:00:00Z';
const label = (val: string, uri: string = post.uri) => ({
	val,
	uri,
	cts,
	src: 'did:plc:ar7c4by46qjdydhdevvrndac'
});
const author = {
	...post.author,
	labels: [{ ...label('!no-unauthenticated', post.author.did), src: post.author.did }]
};
const quote = (extra: object = {}) => ({
	$type: 'app.bsky.embed.record#view',
	record: {
		$type: 'app.bsky.embed.record#viewRecord',
		uri: post.uri,
		author,
		value: post.record,
		...extra
	}
});
const withMedia = (record: object) => ({
	$type: 'app.bsky.embed.recordWithMedia#view',
	media: fixture(2).embed,
	record
});
const self = (val: string) => ({ $type: 'com.atproto.label.defs#selfLabels', values: [{ val }] });
it('evaluates !no-unauthenticated against the viewer, not the fetch or the quoted author', () => {
	for (const view of [
		{ ...post, author },
		{ ...post, embed: quote() },
		{ ...post, embed: withMedia(quote()) },
		{ ...post, record: { labels: self('!no-unauthenticated') } }
	]) {
		expect(cover(view, true)).toBeUndefined();
		expect(cover(view, false)).toMatchObject({ locked: true });
	}
});
it('does not cover ordinary metadata, deep objects, descriptions, negated or expired labels', () => {
	let metadata: unknown = { labels: [label('!warn')] };
	for (let i = 0; i < 20; i++) metadata = { metadata };
	expect(
		cover(
			{
				...post,
				author,
				viewer: metadata,
				record: { ...post.record, labels: self('bot') },
				embed: withMedia(quote({ embeds: [quote({ embeds: [quote({ metadata })] })] })),
				labels: [
					label('verified'),
					{ ...label('porn'), neg: true },
					{ ...label('!hide'), exp: cts }
				]
			},
			true,
			Date.parse(cts)
		)
	).toBeUndefined();
});
it('keeps content and unknown warnings on posts, accounts, self-labels and nested quotes', () => {
	for (const value of [
		'!warn',
		'sexual',
		'nudity',
		'porn',
		'graphic-media',
		'gore',
		'nsfl',
		'other-warning'
	]) {
		const warned = { ...author, labels: [...author.labels, label(value, author.did)] };
		for (const view of [
			{ ...post, labels: [label('bot'), label(value)] },
			{ ...post, author: warned },
			{ ...post, record: { labels: self(value) } },
			{ ...post, embed: withMedia(quote({ author: warned })) },
			{ ...post, embed: quote({ embeds: [quote({ value: { labels: self(value) } })] }) }
		])
			expect(cover(view, true)).toMatchObject({ locked: false });
	}
	expect(
		cover({ ...post, labels: [label('!warn')], embed: quote({ labels: [label('!hide')] }) }, true)
	).toEqual({ reason: 'Hidden by moderators', locked: true });
});
