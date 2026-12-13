import { pack } from './repo';
import { download } from './repo-fetch';

self.onmessage = async ({ data }) => {
	try {
		self.postMessage(pack(await download(data, AbortSignal.timeout(25_000))));
	} catch {
		self.postMessage(null);
	}
};
