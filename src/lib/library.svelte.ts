import { untrack } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { UserState } from '@svelte-atproto/oauth/browser';
import { providers, authorized } from './bookmarks';
import { Archive } from './db';
import { bootstrap } from './bootstrap';
import { publicSources } from './scope';
import type { Order } from './query';
import type { Group } from './collection';
import { sync, refreshBookmarks } from './sync';
import type { Open, Request, Response } from './index.worker';
import IndexWorker from './index.worker?worker';

import { step, shouldWake, isProvider, type Job, type Status } from './auto-sync';
export class Library {
	opening = $state(true);
	storage = $state(false);
	// Network completion can precede the worker's cross-tab revision notice.
	#committed = $state(0);
	#indexed = $state(0);
	updating = $derived(this.#committed > this.#indexed);
	coverage = $state<Partial<Record<Job, Status | 'checking'>>>({});
	retry?: (job: Job) => void;
	result = $state.raw<Extract<Response, { type: 'results' }>>();
	suggestions = $state.raw<string[]>([]);
	#worker?: Worker;
	#port = $state.raw<MessagePort>();
	#id = 0;
	#suggestionId = 0;
	#lastQuery?: string;
	#lastOrder?: Order;
	#sent?: string[];
	search(q: string, order: Order, limit: number, following?: string[]) {
		if (this.#port && following && this.#sent !== following) {
			this.#port.postMessage({ type: 'following', dids: following } satisfies Request);
			this.#sent = following;
		}
		if (this.#lastQuery !== q || this.#lastOrder !== order) this.result = undefined;
		this.#lastQuery = q;
		this.#lastOrder = order;
		this.#port?.postMessage({
			type: 'search',
			id: ++this.#id,
			q,
			order,
			limit,
			displayedId: untrack(() => this.result?.id)
		} satisfies Request);
	}
	suggest(q: string | null, field: Group = 'from', context?: string) {
		this.suggestions = [];
		this.#port?.postMessage({
			type: 'suggest',
			id: ++this.#suggestionId,
			q,
			field,
			context
		} satisfies Request);
	}
	destroy() {
		this.#worker?.terminate();
	}
	// Local view changes never restart a network pass or request a new grant.
	open(session: UserState, demo: boolean, privateView: boolean) {
		this.opening = true;
		this.#indexed = 0;
		this.storage = false;
		this.result = undefined;
		this.suggestions = [];
		const { port1, port2 } = new MessageChannel();
		let closed = false;
		const error = () => {
			if (!closed) {
				this.storage = true;
				this.destroy();
				this.#worker = undefined;
			}
		};
		const start = async () => {
			const did = import.meta.env.DEV && demo ? (await import('./fixtures')).demoDid : session.did;
			if (!did || closed) return;
			this.#worker ??= new IndexWorker();
			this.#worker.onerror = error;
			port1.onmessage = ({ data }: MessageEvent<Response>) => {
				if (closed) return;
				switch (data.type) {
					case 'indexed':
						this.#indexed = data.stamp;
						break;
					case 'results':
						if (data.id !== this.#id) break;
						this.#indexed = Math.max(this.#indexed, data.stamp);
						this.result =
							data.offset && this.result
								? { ...data, posts: [...this.result.posts, ...data.posts] }
								: data;
						break;
					case 'suggestions':
						if (data.id === this.#suggestionId) this.suggestions = data.handles;
						break;
					case 'error':
						error();
						break;
					case 'ready':
						this.opening = false;
						break;
				}
			};
			this.#worker.postMessage(
				{
					did,
					archive: demo ? 'local-demo' : did,
					source: privateView ? 'all' : 'public',
					port: port2
				} satisfies Open,
				[port2]
			);
			this.#port = port1;
		};
		void start().catch(error);
		return () => {
			closed = true;
			port1.close();
			this.#port = undefined;
			this.#sent = undefined;
		};
	}
	// One lifecycle per visible account, independent of the query and local index.
	watch(session: UserState, demo: boolean, fail: boolean) {
		const controller = new AbortController();
		const { signal } = controller;
		const timers = new SvelteMap<Job, ReturnType<typeof setTimeout>>();
		let archive: Archive | undefined;
		const start = async () => {
			const fixtures = import.meta.env.DEV && demo ? await import('./fixtures') : null;
			const did = fixtures?.demoDid ?? session.did;
			if (!did || signal.aborted) return;
			const db = (archive = new Archive(fixtures ? 'local-demo' : did));
			const { client, permissions } = session;
			const pds = session.agent?.session.info.aud;
			const jobs = [...publicSources, ...(fixtures ? providers : authorized(did, permissions))];
			const failures = new SvelteSet<Job>(fixtures && fail ? ['eurosky', 'reposts'] : []);
			const pass = async (job: Job, continuation: boolean): Promise<Status> => {
				if (fixtures) {
					if (failures.delete(job)) return 'unavailable';
					if (isProvider(job)) await fixtures.seedBookmarks(db, job, signal);
					else await fixtures.seed(db, job, signal);
					return 'synced';
				}
				if (!client) return 'unavailable';
				const ctx = {
					db,
					signal,
					continuation,
					changed: () => {},
					bootstrap: pds ? bootstrap(did, pds) : undefined,
					pageBudget: 5,
					parentBudget: 25
				};
				if (isProvider(job)) {
					const status = await refreshBookmarks(ctx, job, did, client, permissions, true);
					return status === 'connect' || status === 'offline' ? 'unavailable' : status;
				}
				return (await sync(ctx, job, did, client, undefined, true)) ?? 'synced';
			};
			const run = async (job: Job, force = false) => {
				if (signal.aborted || !jobs.includes(job)) return;
				clearTimeout(timers.get(job));
				this.coverage[job] = 'checking';
				try {
					const next = await step(
						db,
						job,
						signal,
						(continuation) => pass(job, continuation),
						force
					);
					const stamp = (await db.revision())?.stamp;
					if (signal.aborted) return;
					if (stamp) this.#committed = Math.max(stamp, this.#committed);
					this.coverage[job] = next.status;
					if (!shouldWake(next)) return;
					timers.set(
						job,
						setTimeout(() => void run(job), Math.max(1000, next.due - Date.now()))
					);
				} catch {
					if (!signal.aborted) this.coverage[job] = 'unavailable';
				}
			};
			this.retry = (job) => {
				if (this.coverage[job] === 'unavailable') void run(job, true);
			};
			for (const job of jobs) void run(job);
		};
		void start().catch(() => {
			if (!signal.aborted) this.storage = true;
		});
		return () => {
			controller.abort();
			for (const timer of timers.values()) clearTimeout(timer);
			this.retry = undefined;
			archive?.close();
		};
	}
}
