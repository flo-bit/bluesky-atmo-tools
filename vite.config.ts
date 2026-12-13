import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			adapter: adapter(),
			paths: { relative: false },
			csp: {
				mode: 'hash',
				directives: {
					'script-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['none'],
					'worker-src': ['self', 'blob:'],
					'img-src': ['self', 'data:', 'blob:', 'https://cdn.bsky.app', 'https://video.bsky.app'],
					'frame-src': ['none']
				}
			}
		}),
		tailwindcss()
	],
	// Avoid a Vite dev reload on the first explicit worker import.
	optimizeDeps: { include: ['@huggingface/tokenizers'] },
	worker: { format: 'es' },
	server: { host: '127.0.0.1', strictPort: true },
	preview: { host: '127.0.0.1' }
});
