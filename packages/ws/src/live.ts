import { type OperationDescriptor, statusOf } from "@afora/core/adapters";
import { liveTopicsOf } from "@afora/core/experimental";
import { hears, type WsHub, type WsSocket } from "./hub";
import { after } from "./timer";

/**
 * How the live queries of a stage are read. After an event the server reads
 * the query again for each caller that follows it, to tell only those whose
 * answer changed: these bound that work. Experimental.
 */
export type LiveOptions = {
	/** The least time between two reads of one followed query, whatever the events. @default 1000 */
	readonly everyMs?: number;
	/** The most queries read at once, in each process; the others wait. @default 10 */
	readonly maxReads?: number;
};

const DEFAULTS = { everyMs: 1000, maxReads: 10 } as const;
/** A read that takes longer is a failed one, and lets another start. */
const READ_TIMEOUT_MS = 30_000;
/** The failed reads in a row that end a followed query: the client follows it again. */
const MAX_FAILURES = 5;

/** Why a query is no longer followed. */
export type LiveEndReason =
	/** The caller may no longer call it. */
	| "forbidden"
	/** It could not be read, several times in a row. */
	| "failed";

/** Why `live` is not valid as the option of a stage, or `undefined`. */
export function liveProblem(live: unknown, stage: string): string | undefined {
	if (live === undefined || typeof live === "boolean") return undefined;
	const given = live as Record<string, unknown> | null;
	return typeof given === "object" &&
		given !== null &&
		!Array.isArray(given) &&
		Object.entries(given).every(
			([key, value]) =>
				Object.hasOwn(DEFAULTS, key) &&
				Number.isSafeInteger(value) &&
				(value as number) >= 1 &&
				(value as number) <= 86_400_000,
		)
		? undefined
		: `Expected ${stage}.live to be true or { everyMs?, maxReads? }, whole numbers from 1 to 86400000.`;
}

/** A query to follow, for one caller. */
export interface FollowedQuery {
	readonly operation: OperationDescriptor;
	readonly topics: readonly string[];
	/**
	 * The normal call, for this caller: what it answers as JSON, or its
	 * rejection. With `again`, one that does not count in its `limits`.
	 */
	readonly read: (again: boolean) => Promise<unknown>;
	/**
	 * Whether the caller may be sent every event of the topics: an event then
	 * says no more than they may know, and is told without a read. Asked again
	 * at each check.
	 */
	readonly told: () => Promise<boolean>;
	readonly changed: () => void;
	readonly ended: (reason: LiveEndReason) => void;
}

const encoder = new TextEncoder();

/** What stands for a text: the text itself is not kept. */
async function digestOf(text: string): Promise<string> {
	const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
	return String.fromCharCode(...new Uint8Array(bytes));
}

/** Runs at most `max` at once, the others in the order they came. */
function gateOf(max: number) {
	const waiting: (() => void)[] = [];
	let running = 0;
	return async <T>(run: () => Promise<T>): Promise<T> => {
		if (running >= max) {
			await new Promise<void>((resolve) => waiting.push(resolve));
		} else running += 1;
		try {
			return await run();
		} finally {
			const next = waiting.shift();
			// The place passes to the next one, with no moment in which it is free.
			if (next) next();
			else running -= 1;
		}
	};
}

function within<T>(ms: number, work: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const stop = after(ms, () => reject(new Error("The read took too long.")));
		work.then(resolve, reject).finally(stop);
	});
}

/**
 * Follows queries for the clients of one stage. After an event of its topics
 * a query is read again as its caller, and `changed` is called only when the
 * answer is another one: a client learns nothing it would not by asking.
 */
export function liveQueriesOf(
	live: true | LiveOptions,
	{
		checkMs,
		statuses,
	}: {
		/** How often each query is read with no event, so that lost access is noticed. */
		readonly checkMs: number;
		readonly statuses: Parameters<typeof statusOf>[2];
	},
) {
	const { everyMs, maxReads } = {
		...DEFAULTS,
		...(live === true ? {} : live),
	};
	const gate = gateOf(maxReads);

	return async (
		hub: WsHub,
		{ operation, topics, read, told: mayBeTold, changed, ended }: FollowedQuery,
	): Promise<{ readonly start: () => void; readonly stop: () => void }> => {
		let over = false;
		let started = false;
		let digest = "";
		let told = false;
		let failures = 0;
		/** Something happened that the caller was not told of. */
		let stale = false;
		/** The next look reads the query, even one whose events are told. */
		let checks = false;
		let busy = false;
		let next = 0;
		let stopTimer = () => {};
		let waits = false;
		let stopChecks = () => {};

		/** The digest of the answer: a value, or an error a call answers with. */
		const answer = () =>
			gate(async () => {
				// It may have ended while others were read.
				if (over) return digest;
				try {
					const value = await within(READ_TIMEOUT_MS, read(started));
					return await digestOf(JSON.stringify(value) ?? "null");
				} catch (error) {
					if (isLost(error)) throw error;
					const status = statusOf(error, operation, statuses);
					// "Not found" is an answer, once there was one.
					if (started && status < 500 && ![408, 429].includes(status)) {
						return `${status} ${(error as { readonly name?: string }).name}`;
					}
					throw error;
				}
			});

		/** Whether `error` says the caller may not call: by what it is, as the output may give it any status. */
		const isLost = (error: unknown) =>
			[statusOf(error, operation), statusOf(error, operation, statuses)].some(
				(status) => status === 401 || status === 403,
			);

		const stop = () => {
			if (over) return;
			over = true;
			stopTimer();
			stopChecks();
			for (const topic of topics) hub.unsubscribe(topic, socket);
		};
		const end = (reason: LiveEndReason) => {
			if (over) return;
			stop();
			ended(reason);
		};
		const look = async () => {
			waits = false;
			busy = true;
			const event = stale;
			const checked = checks;
			const reads = checked || !told;
			stale = false;
			checks = false;
			try {
				if (event && told) changed();
				if (reads) {
					if (checked) told = await mayBeTold();
					const now = await answer();
					if (over) return;
					const differs = now !== digest;
					digest = now;
					failures = 0;
					if (differs) changed();
				}
			} catch (error) {
				if (over) return;
				if (isLost(error)) return end("forbidden");
				failures += 1;
				if (failures >= MAX_FAILURES) return end("failed");
				checks = true;
			} finally {
				busy = false;
				next = performance.now() + everyMs * 2 ** failures;
				if (stale || checks) wake();
			}
		};
		/** One look at a time, `everyMs` apart: events that come between share the next. */
		const wake = () => {
			if (over || busy || waits || !started) return;
			waits = true;
			stopTimer = after(Math.max(0, next - performance.now()), () => {
				void look();
			});
		};
		const checkLater = () => {
			stopChecks = after(checkMs, () => {
				checks = true;
				wake();
				checkLater();
			});
		};

		const socket: WsSocket = {
			send() {
				stale = true;
				wake();
			},
		};
		// Followed before it is read: an event between the two is not lost.
		for (const topic of topics) hub.subscribe(topic, socket);
		try {
			// What another process publishes before the hub hears it is found by a check.
			await hears(hub);
			told = await mayBeTold();
			digest = await answer();
		} catch (error) {
			stop();
			throw error;
		}
		return {
			start() {
				if (over || started) return;
				started = true;
				checkLater();
				if (stale) wake();
			},
			stop,
		};
	};
}

/**
 * The topics of a live operation for `input`. One the input does not fit is
 * refused as the call refuses it, which asks first who calls.
 */
export async function topicsFor(
	operation: OperationDescriptor,
	input: unknown,
	read: () => Promise<unknown>,
): Promise<readonly string[]> {
	try {
		return liveTopicsOf(operation, input);
	} catch (error) {
		await read();
		throw error;
	}
}

/**
 * Whether the events of `topics` are told to a caller with no read: they may
 * follow every one of them, and the query has no context, which may hold the
 * tenant it is read in.
 */
export async function isTold(
	operation: Pick<OperationDescriptor, "context">,
	topics: readonly string[],
	mayFollow: (topic: string) => boolean | Promise<boolean>,
): Promise<boolean> {
	if (operation.context !== undefined) return false;
	const allowed = await Promise.all(topics.map(mayFollow));
	return allowed.every((may) => may === true);
}
