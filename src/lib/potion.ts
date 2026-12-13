import { Tokenizer } from '@huggingface/tokenizers';

// minishlab/potion-base-8M (MIT). Shared with the standalone lab, not its runtime.
export const base = 'minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23';
export const hashes = {
	'model.safetensors': 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2',
	'tokenizer.json': 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50',
	'tokenizer_config.json': '6725995e3ab3039857ff5bd99178a7cdf42863abb04449e7bb31feb1f55fe567'
};
export function unit(vector: Float32Array) {
	const norm = Math.sqrt(vector.reduce((s, n) => s + n * n, 0)) || 1;
	for (let i = 0; i < vector.length; i++) vector[i] /= norm;
	return vector;
}
export function potion(buffer: ArrayBuffer, t: Tokenizer) {
	const length = Number(new DataView(buffer).getBigUint64(0, true));
	const { embeddings: h } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
	if (h.dtype !== 'F32' || h.shape[1] !== 256) throw Error('Unexpected Potion table');
	const table = new Float32Array(buffer, 8 + length + h.data_offsets[0], h.shape[0] * 256);
	const unk = t.token_to_id('[UNK]');
	return (text: string) => {
		const out = new Float32Array(256);
		for (const id of t.encode(text, { add_special_tokens: false }).ids) {
			if (id === unk || id >= h.shape[0]) continue;
			for (let j = 0; j < 256; j++) out[j] += table[id * 256 + j];
		}
		return unit(out);
	};
}

export async function loadPotion(download: boolean, signal: AbortSignal) {
	// Never repair an evicted or corrupt cache in the background. Only an explicit
	// opt-in or retry grants permission for network access. Serialize across tabs.
	async function load() {
		const cache = await caches.open('atmo-potion-v1');
		async function file(name: keyof typeof hashes) {
			const url = `https://huggingface.co/${base}/${name}`;
			const hit = await cache.match(url);
			if (!hit && !download) throw Error('Missing model');
			const response =
				hit ??
				(await fetch(url, {
					credentials: 'omit',
					referrerPolicy: 'no-referrer',
					cache: 'no-store',
					signal
				}));
			const bytes = await response.arrayBuffer();
			const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
			if (
				!response.ok ||
				Array.from(digest, (x) => x.toString(16).padStart(2, '0')).join('') !== hashes[name]
			) {
				if (hit) await cache.delete(url);
				throw Error('Invalid model');
			}
			signal.throwIfAborted();
			if (!hit) await cache.put(url, new Response(bytes));
			return bytes;
		}
		const config = JSON.parse(new TextDecoder().decode(await file('tokenizer.json')));
		const settings = JSON.parse(new TextDecoder().decode(await file('tokenizer_config.json')));
		const weights = await file('model.safetensors');
		return potion(weights, new Tokenizer(config, settings));
	}
	return navigator.locks ? navigator.locks.request('atmo-potion-v1', { signal }, load) : load();
}
