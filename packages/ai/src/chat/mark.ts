/**
 * The mark that holds a thread, `busyUntil`: one call at a time writes its
 * messages, whether it answers them or removes them.
 */
import { ownThreadOf } from "./access";
import { ThreadBusy } from "./exceptions";
import type { Row } from "./views";

/** How long the mark of a call holds a thread, unless the call renews it. */
const BUSY = 120_000;
/** How often a call that holds a thread renews its mark. */
const RENEW = 30_000;
/** A mark that holds nothing. */
export const FREE = "1970-01-01T00:00:00.000Z";

export interface Threads {
	findMany(query: object): Promise<readonly Row[]>;
	patchMany(write: object): Promise<{ readonly count: number }>;
}

/**
 * Holds the thread of `threadId` that is of `owner` for this call, and renews
 * the mark until `release`; a 404 when there is none, `ThreadBusy` when
 * another call holds it. Every write of the mark is conditional on the one
 * this call wrote, so it never ends that of another. `took` and `release`
 * write what `stamp` gives with the mark.
 */
export async function hold(
	threads: Threads,
	threadId: unknown,
	owner: string,
	stamp: () => object = () => ({}),
): Promise<{ release(): Promise<void> }> {
	const until = () => new Date(Date.now() + BUSY).toISOString();
	const set = async (where: object, values: object): Promise<boolean> =>
		(
			await threads.patchMany({
				where: { id: threadId, owner, ...where },
				set: values,
				limit: 1,
			})
		).count === 1;
	// Compared and set: the mark is sensitive, so it is matched whole, never by
	// a range. Of two calls that read it free, one write reaches the thread.
	const { busyUntil } = await ownThreadOf(threads, threadId, owner);
	let mark = until();
	if (
		(busyUntil as string) > new Date().toISOString() ||
		!(await set({ busyUntil }, { busyUntil: mark, ...stamp() }))
	) {
		await ownThreadOf(threads, threadId, owner);
		throw new ThreadBusy({ source: "thread" });
	}
	let renewing = Promise.resolve();
	const timer = setInterval(() => {
		renewing = renewing.then(async () => {
			const next = until();
			// One that fails leaves the mark as it was, to expire by itself.
			const renewed = await set({ busyUntil: mark }, { busyUntil: next }).catch(
				() => false,
			);
			if (renewed) mark = next;
		});
	}, RENEW);
	return {
		async release() {
			clearInterval(timer);
			await renewing;
			await set({ busyUntil: mark }, { busyUntil: FREE, ...stamp() });
		},
	};
}
