import { defineConfig } from 'vite';

// Deliberately separate from the SvelteKit router, OAuth and production build.
export default defineConfig({
	cacheDir: 'node_modules/.vite-semantic',
	server: { host: '127.0.0.1', strictPort: true, port: 58436, hmr: false },
	optimizeDeps: {
		entries: ['lab/semantic/index.html'],
		include: ['@huggingface/tokenizers', 'onnxruntime-web/wasm']
	}
});
