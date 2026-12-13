import { parseRepo, type Head } from './repo';

const hubble = 'https://hubble.microcosm.blue';
export const maxBytes = 48 * 1024 * 1024;
async function read(url: string, limit: number, signal: AbortSignal) {
	const response = await fetch(url, {
		signal,
		credentials: 'omit',
		redirect: 'error',
		referrerPolicy: 'no-referrer',
		cache: 'no-store'
	});
	if (
		response.status !== 200 ||
		!response.body ||
		Number(response.headers.get('content-length')) > limit
	) {
		void response.body?.cancel();
		throw Error('Snapshot unavailable');
	}
	const reader = response.body.getReader();
	let bytes = new Uint8Array(Math.min(limit, 65536)),
		length = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return bytes.subarray(0, length);
		if (length + value.length > limit) {
			void reader.cancel();
			throw Error('Snapshot too large');
		}
		if (length + value.length > bytes.length) {
			const next = new Uint8Array(
				Math.min(limit, Math.max(bytes.length * 2, length + value.length))
			);
			next.set(bytes);
			bytes = next;
		}
		bytes.set(value, length);
		length += value.length;
	}
}

export async function download({ did, pds }: { did: string; pds: string }, signal: AbortSignal) {
	if (
		!/^did:(plc|web):[a-zA-Z0-9._:%-]+$/.test(did) ||
		new URL(pds).origin !== pds ||
		!pds.startsWith('https://') ||
		pds === hubble
	)
		throw Error('Invalid account');
	const endpoint = (host: string, method: string) =>
		`${host}/xrpc/com.atproto.sync.${method}?did=${encodeURIComponent(did)}`;
	async function info(host: string, method: string) {
		const bytes = await read(
			endpoint(host, method),
			8192,
			AbortSignal.any([signal, AbortSignal.timeout(4000)])
		);
		return JSON.parse(new TextDecoder().decode(bytes));
	}
	const head: Head = await info(pds, 'getLatestCommit');
	if (!head?.cid || !head.rev) throw Error('No current PDS head');
	const mirror = await info(hubble, 'getRepoStatus').catch(() => null);
	signal.throwIfAborted();
	const star = mirror?.did === did && mirror.active === true && mirror.rev === head.rev;
	// Never download a second large body on failure. listRecords is already in progress.
	const url = star ? endpoint(hubble, 'getRepo') + '&accept=star-lite' : endpoint(pds, 'getRepo');
	return parseRepo(await read(url, maxBytes, signal), did, head, star);
}
