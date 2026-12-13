import { Tokenizer } from '@huggingface/tokenizers';
import { base, hashes, potion, unit } from '../../src/lib/potion';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

export type Embed = (text: string) => Promise<Float32Array>;
const specs = {
	potion: [base, 'model.safetensors', hashes['model.safetensors']],
	mini: [
		'Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9',
		'onnx/model_quantized.onnx',
		'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'
	]
} as const;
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
	const encoder = model === 'mini' ? await mini(buffer, tokenizer) : potion(buffer, tokenizer);
	const embed: Embed = async (text) => encoder(text);
	await embed('warm up');
	return {
		embed,
		stats: { model, bytes, downloaded, files, setup: performance.now() - start - files }
	};
}
