import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { lstat, readFile, rename, writeFile } from 'node:fs/promises';
import { build, runnerImport } from 'vite';

// A fixed in-memory asset map, never a dev server rooted at the archive directory.
export function preview(
	port: number,
	key: string,
	payload: Buffer,
	assets: Map<string, string | Uint8Array>
) {
	const host = `127.0.0.1:${port}`;
	return createServer((req, res) => {
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('Referrer-Policy', 'no-referrer');
		res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader(
			'Content-Security-Policy',
			"default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self' https://huggingface.co https://*.hf.co https://*.huggingface.co; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
		);
		const reject = () => {
			res.writeHead(403).end();
		};
		if (req.headers.host !== host) return reject();
		if (req.method === 'POST' && req.url === '/snapshot') {
			if (
				req.headers.origin !== `http://${host}` ||
				req.headers['sec-fetch-site'] !== 'same-origin' ||
				req.headers['x-lab-key'] !== key
			)
				return reject();
			res.setHeader('Content-Type', 'application/json');
			res.end(payload);
			return;
		}
		const path = req.url ?? '';
		const asset = assets.get(path);
		if (req.method !== 'GET' || !asset) return reject();
		res.setHeader(
			'Content-Type',
			path === '/'
				? 'text/html; charset=utf-8'
				: path.endsWith('.css')
					? 'text/css'
					: 'text/javascript'
		);
		res.end(asset);
	});
}
async function main() {
	const [action, dir] = process.argv.slice(2);
	if (!/^\/tmp\/local-search\.[a-zA-Z0-9]+$/.test(dir)) throw Error();
	const info = await lstat(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw Error();
	if (action === 'import') {
		const { module } = await runnerImport<typeof import('./public-import')>(
			'./lab/semantic/public-import.ts',
			{ configFile: false, envFile: false }
		);
		return module.collect(dir);
	}
	if (action !== 'serve') throw Error();
	const path = `${dir}/public.json`;
	const file = await lstat(path);
	if (!file.isFile() || file.size > 64000000 || file.uid !== info.uid || (file.mode & 0o077) !== 0)
		throw Error();
	const payload = await readFile(path);
	const bundle = await build({
		configFile: false,
		envFile: false,
		publicDir: false,
		root: 'lab/semantic',
		logLevel: 'silent',
		build: { write: false, rollupOptions: { input: 'lab/semantic/public.html' } }
	});
	if (Array.isArray(bundle) || !('output' in bundle)) throw Error();
	const assets = new Map<string, string | Uint8Array>();
	for (const a of bundle.output) {
		if (a.fileName === 'public.html' || /\.(js|css)$/.test(a.fileName))
			assets.set(
				a.fileName === 'public.html' ? '/' : `/${a.fileName}`,
				a.type === 'asset' ? a.source : a.code
			);
	}
	if (!assets.has('/')) throw Error();
	const port = 58440;
	const key = randomBytes(24).toString('hex');
	const server = preview(port, key, payload, assets);
	server.on('error', () => {
		console.error('Preview unavailable');
		process.exitCode = 1;
	});
	server.listen(port, '127.0.0.1', async () => {
		try {
			await writeFile(`${dir}/key.new`, key, { mode: 0o600, flag: 'wx' });
			await rename(`${dir}/key.new`, `${dir}/key.txt`);
			console.log(
				`http://127.0.0.1:${port}/ ready. Paste the temporary code from key.txt in the snapshot directory.`
			);
		} catch {
			server.close();
			process.exitCode = 1;
		}
	});
}
if (import.meta.main)
	main().catch(() => {
		console.error('Local operation failed. Check the directory, permissions and public endpoints.');
		process.exitCode = 1;
	});
