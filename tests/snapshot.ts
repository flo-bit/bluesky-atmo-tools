import * as CID from '@atcute/cid';
import { encode, toBytes } from '@atcute/cbor';
import { writeCarStream } from '@atcute/car';
import { MemoryBlockStore, NodeStore, NodeWrangler } from '@atcute/mst';
import { treeRoot } from '../src/lib/repo';

export const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
export const pds = 'https://pds.example.test';
export const rev = '3l3h3z2k22s2a';
export const date = '2024-12-01T10:12:34Z';
export const subject = (i: number) =>
	`at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/app.bsky.feed.post/${String(i).padStart(13, '0')}`;
function field(bytes: Uint8Array) {
	const length = [];
	let n = bytes.length;
	while (n >= 128) {
		length.push((n & 127) | 128);
		n >>>= 7;
	}
	return Buffer.concat([Buffer.from([...length, n]), bytes]);
}
export async function snapshot(size = 147, benchmark = false) {
	const store = new MemoryBlockStore();
	const editor = new NodeWrangler(new NodeStore(store));
	const records: [string, Uint8Array<ArrayBuffer>][] = [];
	const parts: Buffer[] = [];
	for (const suffix of ['feed.like', 'feed.post', 'feed.repost', 'graph.follow']) {
		const type = 'app.bsky.' + suffix;
		const count = suffix === 'graph.follow' ? 1 : size;
		for (let i = 0; i < count; i++) {
			const key = `${type}/${String(i).padStart(13, '0')}`;
			const content =
				suffix === 'feed.post'
					? { text: `Sample post ${i} about coffee on the train. ` + 'x'.repeat(i % 180) }
					: {
							subject: {
								uri: subject(i),
								cid: 'bafyreihmh6lpqcmyus4kt4rsypvxgvnvzkmj4aqczyewol5rsf7pdzzta4'
							}
						};
			const bytes = encode({ $type: type, createdAt: date, ...content });
			records.push([key, bytes]);
			parts.push(field(Buffer.from(key)), field(bytes));
		}
	}
	// Use the independent incremental MST implementation for correctness tests.
	let root: string | null = null;
	if (!benchmark)
		for (const [key, bytes] of records) {
			const link = CID.toCidLink(CID.createSync(113, bytes));
			await store.put(link.$link, bytes);
			root = await editor.putRecord(root, key, link);
		}
	const data = root ? CID.toCidLink(CID.fromString(root)) : await treeRoot(records);
	const partial = { did, rev, version: 3, prev: null, sig: toBytes(new Uint8Array(64)) };
	const commit = encode({ ...partial, data });
	const link = CID.toCidLink(CID.createSync(113, commit));
	await store.put(link.$link, commit);
	const star = Buffer.concat([
		Buffer.from([42, 108, 0]),
		CID.toLinkBytes(data),
		field(encode(partial)),
		...parts
	]);
	const blocks = [...store.blocks].map(([key, bytes]) => ({
		cid: CID.toLinkBytes({ $link: key }),
		data: bytes
	}));
	const car = Buffer.concat(await Array.fromAsync(writeCarStream([link], blocks)));
	return { star, car, head: { cid: link.$link, rev } };
}
