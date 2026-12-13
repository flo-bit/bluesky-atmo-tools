import { fromUint8Array } from '@atcute/car';
import { decode, encode } from '@atcute/cbor';
import * as CID from '@atcute/cid';
import { assertMstKey, getKeyHeight, MSTNode } from '@atcute/mst';
import type { Snapshot, Packed } from './bootstrap';

// Avoid cloning a six-figure object graph on the UI thread, both at the
// worker boundary and during IndexedDB writes. Unpack only one page at a time.
export function pack(snapshot: Snapshot) {
	const packed: Packed = { likes: [], posts: [], reposts: [] };
	for (const name of ['likes', 'posts', 'reposts'] as const) {
		const list = snapshot[name];
		if (list.length <= 100) continue;
		for (let i = 0; i < list.length; i += 100)
			packed[name].push(JSON.stringify(list.slice(i, i + 100)));
	}
	return packed;
}

export type Head = { cid: string; rev: string };
const cid = (bytes: Uint8Array) => CID.toCidLink(CID.createSync(0x71, bytes));
function check(valid: unknown): asserts valid {
	if (!valid) throw Error('Invalid repository snapshot');
}

// STAR-lite v0 omits the tree. Fold sorted keys into one open node per
// height, closing lower right edges as soon as a higher key arrives.
export async function treeRoot(records: Iterable<[string, Uint8Array]>) {
	const stack: { keys: string[]; values: CID.CidLink[]; children: (CID.CidLink | null)[] }[] = [];
	async function close(height: number) {
		let right: CID.CidLink | null = null;
		for (let i = 0; i < height; i++) {
			const node = stack[i];
			delete stack[i];
			if (!node && !right) continue;
			const tree = await MSTNode.create(node?.keys ?? [], node?.values ?? [], [
				...(node?.children ?? []),
				right
			]);
			right = await tree.cid();
		}
		return right;
	}
	for (const [key, bytes] of records) {
		const height = await getKeyHeight(key);
		const child = await close(height);
		const node = (stack[height] ??= { keys: [], values: [], children: [] });
		node.keys.push(key);
		node.values.push(cid(bytes));
		node.children.push(child);
	}
	return (await close(stack.length)) ?? MSTNode.empty().cid();
}

export async function parseRepo(bytes: Uint8Array, did: string, head: Head, star: boolean) {
	const result: Snapshot = { likes: [], posts: [], reposts: [] };
	let previous = '',
		count = 0,
		expanded = 0;
	function record(key: string, body: Uint8Array) {
		assertMstKey(key);
		check(key > previous && ++count <= 150_000 && body.length && body.length <= 1_048_576);
		previous = key;
		const [collection, rkey] = key.split('/');
		const source =
			collection === 'app.bsky.feed.like'
				? 'likes'
				: collection === 'app.bsky.feed.repost'
					? 'reposts'
					: collection === 'app.bsky.feed.post'
						? 'posts'
						: null;
		if (!source) return;
		// A CAR may reference a single large record body under many keys.
		expanded += body.length + key.length + did.length;
		check(expanded <= 64 * 1024 * 1024);
		const value = decode(body) as {
			$type?: string;
			subject?: { uri?: unknown };
			createdAt?: unknown;
		};
		check(value?.$type === collection);
		const uri = `at://${did}/${key}`;
		const subject = source === 'posts' ? uri : value.subject?.uri;
		check(rkey.length <= 512 && typeof subject === 'string' && subject.length <= 8192);
		result[source].push({
			uri,
			value: {
				subject: source === 'posts' ? undefined : { uri: subject },
				createdAt:
					source !== 'posts' && typeof value.createdAt === 'string' ? value.createdAt : undefined
			}
		});
	}
	function commit(body: Uint8Array, data?: CID.CidLink) {
		check(body.length && body.length <= 4096);
		const value = decode(body) as { did: string; rev: string; version: number; data?: CID.CidLink };
		check(value.did === did && value.rev === head.rev && value.version === 3);
		if (data) {
			check(!('data' in value));
			value.data = data;
			check(cid(encode(value)).$link === head.cid);
		}
		check(CID.isCidLink(value.data));
		return value.data;
	}
	if (star) {
		check(bytes[0] === 42 && bytes[1] === 108 && bytes[2] === 0);
		const root = CID.toCidLink(CID.decode(bytes.subarray(3, 39)));
		let offset = 39;
		function field(max: number) {
			let size = 0;
			for (let shift = 0; ; shift += 7) {
				check(shift <= 14 && offset < bytes.length);
				const byte = bytes[offset++];
				size |= (byte & 127) << shift;
				if (byte < 128) {
					check(byte && size <= max && offset + size <= bytes.length);
					const start = offset;
					offset += size;
					return bytes.subarray(start, offset);
				}
			}
		}
		commit(field(4096), root);
		function* entries(): Generator<[string, Uint8Array]> {
			const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
			while (offset < bytes.length) {
				const key = text.decode(field(830));
				const body = field(1_048_576);
				record(key, body);
				yield [key, body];
			}
		}
		check((await treeRoot(entries())).$link === root.$link);
	} else {
		const car = fromUint8Array(bytes);
		check(car.roots.length === 1 && car.roots[0].$link === head.cid);
		const blocks = new Map<string, Uint8Array>();
		let total = 0;
		for (const block of car) {
			check(++total <= 250_000);
			blocks.set(CID.toString(block.cid), block.bytes);
		}
		function get(link: string) {
			const body = blocks.get(link);
			check(body);
			return body;
		}
		// Only reachable records are history. Blocks can be unordered or shared.
		async function walk(link: CID.CidLink, depth: number) {
			check(depth < 64);
			const node = await MSTNode.deserialize(get(link.$link));
			blocks.delete(link.$link);
			for (const [i, child] of node.subtrees.entries()) {
				if (child) await walk(child, depth + 1);
				if (i < node.keys.length) record(node.keys[i], get(node.values[i].$link));
			}
		}
		await walk(commit(get(head.cid)), 0);
	}
	for (const list of Object.values(result)) list.reverse();
	return result;
}
