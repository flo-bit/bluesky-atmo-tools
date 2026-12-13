import { checkpointKey, providers, type Provider } from './bookmarks';
import type { Archive, Checkpoint, Schedule, Source } from './db';

export type Job = Exclude<Source, 'bookmarks'> | Provider;
export type Status = Schedule['status'];
const minute = 60_000;
export function isProvider(job: Job): job is Provider {
	return providers.some((p) => p === job);
}
function position({ cursor, catchup, head, retryAfter, source, bulk }: Checkpoint) {
	return JSON.stringify([cursor, catchup?.cursor, head, source === 'replies' && retryAfter, bulk]);
}

export function shouldWake(schedule: Schedule) {
	// After repeated failures, wait for a later foreground/reconnect (still
	// respecting the durable cooldown) or an explicit retry in Settings.
	return schedule.status !== 'unavailable' || schedule.delay < 8 * minute;
}
// One pass per due job across all visible tabs. Timers never own a lock. A
// suspended tab can resume at the durable cursor without replaying fresh work.
export async function step(
	db: Archive,
	job: Job,
	signal: AbortSignal,
	run: (continuation: boolean) => Promise<Status>,
	force = false
) {
	const key = isProvider(job) ? checkpointKey(job) : job;
	const source = `sync:${key}` as const;
	const lock = isProvider(job)
		? `${db.name}:schedule:${job}`
		: `archive:${db.name.slice('atmo-'.length)}`;
	return navigator.locks.request(lock, { signal }, async () => {
		const last = await db.meta.get(source);
		const previous = last && 'due' in last ? last : undefined;
		if (previous && previous.due > Date.now() && !(force && previous.status === 'unavailable'))
			return previous;
		const before = position(await db.checkpoint(key));
		signal.throwIfAborted();
		const now = Date.now();
		// Even a very long import must revisit recent parents and rotate omissions.
		const continuation = previous?.status === 'paused' && now - previous.refreshed < 15 * minute;
		let status: Status;
		try {
			status = await run(continuation);
		} catch {
			signal.throwIfAborted();
			status = 'unavailable';
		}
		const checkpoint = await db.checkpoint(key);
		const after = position(checkpoint);
		const positions = [...(previous?.positions ?? []).slice(-7), before];
		if (status === 'paused' && positions.includes(after)) status = 'partial';
		if (status === 'synced' && checkpoint.pending?.length) status = 'partial';
		const delay =
			status === 'paused'
				? job === 'replies'
					? 20_000
					: 10_000
				: status === 'unavailable'
					? Math.min(60 * minute, previous?.status === 'unavailable' ? previous.delay * 2 : minute)
					: status === 'partial'
						? 60 * minute
						: 15 * minute;
		const next: Schedule = {
			source,
			status,
			due: Date.now() + delay,
			delay,
			refreshed: continuation ? previous.refreshed : now,
			positions: status === 'paused' ? positions : undefined
		};
		signal.throwIfAborted();
		await db.meta.put(next);
		return next;
	});
}
