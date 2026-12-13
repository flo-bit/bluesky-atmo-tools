import { Tokenizer } from '@huggingface/tokenizers';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

export type Embed = (text: string) => Promise<Float32Array>;
const specs = {
	potion: [
		'minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23',
		'model.safetensors',
		'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2'
	],
	mini: [
		'Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9',
		'onnx/model_quantized.onnx',
		'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'
	]
} as const;
function unit(vector: Float32Array) {
	const norm = Math.sqrt(vector.reduce((s, n) => s + n * n, 0)) || 1;
	for (let i = 0; i < vector.length; i++) vector[i] /= norm;
	return vector;
}
function potion(buffer: ArrayBuffer, t: Tokenizer): Embed {
	const length = Number(new DataView(buffer).getBigUint64(0, true));
	const { embeddings: h } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
	if (h.dtype !== 'F32' || h.shape[1] !== 256) throw Error('Unexpected Potion table');
	const table = new Float32Array(buffer, 8 + length + h.data_offsets[0], h.shape[0] * 256);
	const unk = t.token_to_id('[UNK]');
	return async (text) => {
		const out = new Float32Array(256);
		for (const id of t.encode(text, { add_special_tokens: false }).ids) {
			if (id === unk || id >= h.shape[0]) continue;
			for (let j = 0; j < 256; j++) out[j] += table[id * 256 + j];
		}
		return unit(out);
	};
}
async function mini(buffer: ArrayBuffer, t: Tokenizer): Promise<Embed> {
	const ort = await import('onnxruntime-web/wasm');
	ort.env.wasm.numThreads = 1;
	ort.env.wasm.wasmPaths = { wasm: new URL(wasm, location.href).href };
	const session = await ort.InferenceSession.create(buffer, { executionProviders: ['wasm'] });
	return async (text) => {
		const ids = t.encode(text).ids;
		if (ids.length > 256) ids.splice(255, ids.length - 256);
		const tensor = (data: bigint[]) => new ort.Tensor('int64', data, [1, ids.length]);
		const output = await session.run({
			input_ids: tensor(ids.map(BigInt)),
			attention_mask: tensor(ids.map(() => 1n)),
			token_type_ids: tensor(ids.map(() => 0n))
		});
		// One unpadded sentence. Sum pooling followed by normalization equals normalized mean.
		const hidden = output.last_hidden_state.data as Float32Array;
		const out = new Float32Array(384);
		for (let i = 0; i < hidden.length; i++) out[i % 384] += hidden[i];
		Object.values(output).forEach((tensor) => tensor.dispose());
		return unit(out);
	};
}
export async function load(model: keyof typeof specs, status: (s: string) => void) {
	const [base, weights, hash] = specs[model];
	const cache = await caches.open('semantic-demo-v1');
	let downloaded = 0,
		bytes = 0;
	async function file(name: string) {
		const url = `https://huggingface.co/${base}/${name}`;
		const hit = await cache.match(url);
		const response =
			hit ??
			(await fetch(url, {
				credentials: 'omit',
				referrerPolicy: 'no-referrer',
				cache: 'no-store',
				signal: AbortSignal.timeout(120000)
			}));
		if (!response.ok) throw Error('Download failed');
		const data = await response.arrayBuffer();
		if (name === weights) {
			const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
			if (Array.from(digest, (x) => x.toString(16).padStart(2, '0')).join('') !== hash) {
				await cache.delete(url);
				throw Error('Invalid weights');
			}
		}
		bytes += data.byteLength;
		if (!hit) {
			downloaded += data.byteLength;
			await cache.put(url, new Response(data));
		}
		return data;
	}
	async function json(name: string) {
		return JSON.parse(new TextDecoder().decode(await file(name)));
	}
	status(`Loading ${model === 'mini' ? 'MiniLM' : 'Potion'} files…`);
	const start = performance.now();
	const [buffer, config, settings] = await Promise.all([
		file(weights),
		json('tokenizer.json'),
		json('tokenizer_config.json')
	]);
	const files = performance.now() - start;
	const tokenizer = new Tokenizer(config, settings);
	const embed = model === 'mini' ? await mini(buffer, tokenizer) : potion(buffer, tokenizer);
	await embed('warm up');
	return {
		embed,
		stats: { model, bytes, downloaded, files, setup: performance.now() - start - files }
	};
}
