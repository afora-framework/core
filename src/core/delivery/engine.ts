import { currentTime } from "../clock";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception, errorMessageOf } from "../exception/exception";
import { clock, elapsed, type LogLevel, writeLog } from "../logger/logger";
import { RepositoryEntityNotFound } from "../repository/exceptions";
import { endSpan, failSpan, runInSpan, startSpan } from "../tracing/tracing";
import { scheduleOf } from "./cron";
import { InvalidDeliveryRequest } from "./engine-exceptions";
import { DeliveryRejected } from "./exceptions";
import { lastErrorNoteOf } from "./note";
import { deliveryReaderOf, type UnreadableDelivery } from "./read";
import type {
	DeliveryMessage,
	DeliveryStatus,
} from "./types/delivery.interface";
import type {
	DeliveryDrainOptions,
	DeliveryEngine,
	DeliveryEngineSettings,
	DeliveryReport,
	DeliveryRow,
	DeliveryTarget,
} from "./types/engine.interface";
import { timerWait, type Worker, workerOf } from "./worker";
import { isStale, openDelivery } from "./write";

/** How many deliveries a read takes. */
const BATCH = 50;
/** The default milliseconds between two reads of a queue. */
const EVERY = 1000;
/** The default milliseconds `stop` waits for what is running. */
const GRACE = 25_000;
/** How often a worker looks for finished deliveries to remove, in milliseconds. */
const CLEAN_EVERY = 60_000;
/** How long a delivery for an unknown target is put off, in milliseconds. */
const UNKNOWN_TARGET_DELAY = 60_000;
/** How long one that could not be claimed is left alone, in milliseconds. */
const REFUSED_DELAY = 10_000;
/** How many deliveries of a queue run at once, unless it says. */
const CONCURRENCY = 5;
/** The longest wait a timer takes; a longer one would end at once. */
const MAX_TIMER = 2 ** 31 - 1;
/** The most a failure keeps of its error, in bytes of UTF-8. */
const MAX_ERROR = 1024;

/** The last date of four digits, which is what a `dueAt` takes. */
const MAX_DATE = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/**
 * The `dueAt` of a delivery that ended and could not let the next of its
 * chain go: before any other, so that the next pass finds it at once.
 */
const OWES_NEXT = new Date(0).toISOString();

const iso = (ms: number): string =>
	new Date(Math.min(ms, MAX_DATE)).toISOString();

/** What `read` gives, or `otherwise` when it throws: a publisher may reject with anything. @internal */
export function safely<Value>(read: () => Value, otherwise: Value): Value {
	try {
		return read();
	} catch {
		return otherwise;
	}
}

/**
 * The name and message of `error`, and `note` after them, as text any store
 * takes: no NUL, which
 * Postgres refuses, no broken character, and at most `MAX_ERROR` bytes. Never
 * throws, whatever `error` is. @internal
 */
export function errorTextOf(error: unknown, note?: string): string {
	const name = safely(
		() => `${error instanceof Error ? error.name : "Error"}`,
		"Error",
	);
	const message = safely(
		() => `${errorMessageOf(error)}`,
		"a value that has no text",
	);
	const bytes = new TextEncoder().encode(
		(note === undefined
			? `${name}: ${message}`
			: `${name}: ${message.replace(/\.$/, "")}: ${note}`
		).replaceAll("\0", ""),
	);
	if (bytes.length <= MAX_ERROR) return new TextDecoder().decode(bytes);
	let end = MAX_ERROR;
	// Back to the start of a character.
	while (((bytes[end] as number) & 0xc0) === 0x80) end--;
	return new TextDecoder().decode(bytes.subarray(0, end));
}

/** The places of a queue, shared by every pass of the process. */
class Slots {
	#used = 0;
	#waiting: (() => void)[] = [];
	/** How many chained deliveries were let go: a pass that sees it move reads again. */
	opened = 0;

	constructor(readonly limit: number) {}

	/** Takes a place once there is one; `false` when `halted` first. */
	async take(halted: () => boolean): Promise<boolean> {
		while (!halted()) {
			if (this.#used < this.limit) {
				this.#used++;
				return true;
			}
			await new Promise<void>((resolve) => this.#waiting.push(resolve));
		}
		return false;
	}

	release(): void {
		this.#used--;
		this.wake();
	}

	/** Has everyone who waits look again. */
	wake(): void {
		const waiting = this.#waiting;
		this.#waiting = [];
		for (const resolve of waiting) resolve();
	}
}

/** What one call of `drain`, or one tick of the worker, shares among its queues. */
interface Pass {
	/** When it started: what becomes due later is for the next one. */
	readonly now: number;
	readonly halted: () => boolean;
	readonly report: {
		-readonly [Key in keyof DeliveryReport]: DeliveryReport[Key];
	};
	readonly running: Set<Promise<void>>;
	/** The failures of the store, the first of which `drain` rejects with. */
	readonly failures: unknown[];
}

/** A delivery this process holds, with what handles it. */
interface Claimed {
	readonly row: DeliveryRow;
	readonly target: DeliveryTarget;
	/** When its lease ends, in epoch milliseconds. */
	readonly until: number;
	/** The milliseconds until it runs again, if it fails. */
	readonly delay: number;
	/** The reading of the stopwatch when it was claimed. */
	readonly started: number;
	/** Whether the log says already that it runs past its lease. */
	overdue: boolean;
}

/**
 * The engine: claims due deliveries by their version, runs each under a
 * lease and marks it. At least once, never at most once: a process that
 * stops between the handler and the mark has the delivery run again.
 * @internal
 */
export function deliveryEngineOf(
	settings: DeliveryEngineSettings,
): DeliveryEngine {
	const { source, repository, targetOf, retention, logger, tracer } = settings;
	const wait = settings.wait ?? timerWait;
	const queues = Object.keys(settings.queues);
	const slots = new Map(
		Object.entries(settings.queues).map(([queue, { concurrency }]) => [
			queue,
			new Slots(concurrency ?? CONCURRENCY),
		]),
	);
	const slotsOf = (queue: string): Slots => slots.get(queue) as Slots;

	/** What runs now: passes and deliveries, for `stop` to wait for. */
	const active = new Set<Promise<void>>();
	/** The deliveries whose handler runs here, by id: this process does not claim them again. */
	const held = new Map<string, Claimed>();
	/** Until when a delivery that could not be claimed is left alone, by id. */
	const refused = new Map<string, number>();
	/** The rows the log says already that cannot be read. */
	const reported = new Set<string>();
	/** Replaced by `stop`: the passes of the one before claim nothing more. */
	let session = { stopped: false };
	let worker: Worker | undefined;
	let claimer: string | undefined;
	/** Made on first use: some platforms give no random values at load. */
	const claimerOf = (): string => {
		claimer ??= `${source}:${globalThis.crypto.randomUUID()}`;
		return claimer;
	};

	const fail = (reason: string): never => {
		throw new InvalidDeliveryRequest({ source, details: { reason } });
	};
	const chosen = (given: readonly string[] | undefined): readonly string[] => {
		if (given === undefined) return queues;
		if (given.length === 0) {
			fail(
				"Expected queues to name one at least; leave it out for all of them.",
			);
		}
		for (const queue of given) {
			if (!slots.has(queue)) {
				fail(`No queue "${queue}": expected ${queues.join(", ")}.`);
			}
		}
		return [...new Set(given)];
	};
	const durationOf = (name: string, value: number, least: number): number =>
		value >= least && value <= MAX_TIMER
			? value
			: fail(
					`Expected ${name} to be milliseconds, from ${least} to ${MAX_TIMER}.`,
				);
	/** When a pass ends by its `until`, and how long until it is worth asking again. */
	const limitOf = (until: DeliveryDrainOptions["until"]) => {
		if (until === undefined) return undefined;
		if (typeof until === "function") return { over: until, left: () => EVERY };
		const deadline = until instanceof Date ? until.getTime() : until;
		if (typeof deadline !== "number" || Number.isNaN(deadline)) {
			fail("Expected until to be a Date, epoch milliseconds or a function.");
		}
		return {
			over: () => currentTime() >= deadline,
			left: () => Math.min(Math.max(deadline - currentTime(), 1), MAX_TIMER),
		};
	};
	/** Has the passes that wait for a place look again once `limit` is over. */
	const watch = async (
		limit: NonNullable<ReturnType<typeof limitOf>>,
		signal: AbortSignal,
	) => {
		while (!signal.aborted && !limit.over()) await wait(limit.left(), signal);
		for (const each of slots.values()) each.wake();
	};

	const log = (
		level: LogLevel,
		event: string,
		row: DeliveryRow,
		started: number,
		more: Readonly<Record<string, unknown>> = {},
	) => {
		const schedule = scheduleOf(row);
		writeLog(logger, level, event, {
			id: row.id,
			kind: row.kind,
			queue: row.queue,
			target: row.target,
			...(schedule === undefined ? {} : { schedule }),
			attempt: row.attempts,
			ms: elapsed(started),
			...more,
		});
	};
	const storeFailed = (
		pass: Pass,
		queue: string,
		error: unknown,
		of: { readonly id?: string; readonly schedule?: string } = {},
	) => {
		pass.failures.push(error);
		writeLog(logger, "error", "delivery-drain-failed", {
			queue,
			...of,
			error: errorTextOf(error),
		});
	};

	/** Says once that `claimed` still runs after its lease: another process may run it too. */
	const warnOverdue = (claimed: Claimed) => {
		if (claimed.overdue || currentTime() < claimed.until) return;
		claimed.overdue = true;
		log("warn", "delivery-overdue", claimed.row, claimed.started);
	};
	/** Whether this process leaves `id` alone: it runs it, or could not claim it just now. */
	const leaves = (id: string): boolean => {
		const claimed = held.get(id);
		if (claimed !== undefined) {
			warnOverdue(claimed);
			return true;
		}
		const until = refused.get(id);
		return until !== undefined && currentTime() < until;
	};
	/** Forgets the deliveries whose wait ended, seen again or not. */
	const forget = () => {
		const now = currentTime();
		for (const [id, until] of refused) if (until <= now) refused.delete(id);
	};

	/** Says once that a stored row cannot be read: it stays, and the others go on. */
	const reportUnreadable = (
		queue: string,
		status: DeliveryStatus,
		{ error, id }: UnreadableDelivery,
	) => {
		const text = errorTextOf(error);
		const key = id ?? `${queue} ${status} ${text}`;
		if (reported.has(key)) return;
		reported.add(key);
		writeLog(logger, "error", "delivery-unreadable", {
			queue,
			status,
			...(id === undefined ? {} : { id }),
			error: text,
		});
	};

	const reader = deliveryReaderOf(repository, reportUnreadable);

	/** When a delivery that ends now can be removed. */
	const removableAt = (): string => iso(currentTime() + retention);

	/** Keeps `work`, which does not reject, in `sets` while it runs. */
	const track = (work: Promise<void>, ...sets: Set<Promise<void>>[]) => {
		for (const set of sets) set.add(work);
		void work.then(() => {
			for (const set of sets) set.delete(work);
		});
	};

	/** Lets the next of the chain go, before the one that ends is marked. */
	const openNext = async (row: DeliveryRow) => {
		if (row.next === undefined) return;
		const next = await openDelivery(repository, row.next);
		if (next === undefined) return;
		const places = slots.get(next.queue);
		if (places !== undefined) places.opened++;
		worker?.wake();
	};

	/**
	 * `openNext`, or `false` when the store fails or cannot read the next one.
	 * The one that ends is marked all the same, so that it does not run again.
	 */
	const letNextGo = async (pass: Pass, row: DeliveryRow): Promise<boolean> => {
		try {
			await openNext(row);
			return true;
		} catch (error) {
			const id = row.next as string;
			if (await reader.isUnreadable(id, error)) {
				reportUnreadable(row.queue, "held", { error, id });
			} else storeFailed(pass, row.queue, error, { id });
			return false;
		}
	};

	/**
	 * Marks `row` as ended, after it let the next of its chain go. One that
	 * could not keeps its `claimedBy`, and `clean` lets the next go later: in
	 * one write, so that a process that stops here strands nothing.
	 */
	const end = async (
		pass: Pass,
		row: DeliveryRow,
		status: "done" | "dead",
		dueAt: () => string,
	): Promise<boolean> => {
		const free = await letNextGo(pass, row);
		row.change.status(status);
		row.change.dueAt(free ? dueAt() : OWES_NEXT);
		row.change.claimedBy(free ? undefined : claimerOf());
		return store(row);
	};

	/** Stores `row`; `false` when another worker wrote it since it was read. */
	const store = async (row: DeliveryRow): Promise<boolean> => {
		try {
			await repository.update(row);
			return true;
		} catch (error) {
			if (isStale(error)) return false;
			throw error;
		}
	};

	/** Gives up on `row`, which keeps `kept`; `false` when another worker wrote it first. */
	const bury = async (
		pass: Pass,
		row: DeliveryRow,
		started: number,
		error: string,
		kept = error,
	): Promise<boolean> => {
		row.change.lastError(kept);
		if (!(await end(pass, row, "dead", () => iso(currentTime())))) return false;
		pass.report.dead++;
		log("error", "delivery-dead", row, started, { error });
		return true;
	};

	/** When a delivery that failed runs again: after this pass, whatever the backoff. */
	const nextAttempt = (pass: Pass, delay: number): string =>
		iso(Math.max(currentTime() + delay, pass.now + 1));

	/** Holds `row` for this process; `undefined` when there is nothing to run. */
	const claim = async (
		pass: Pass,
		row: DeliveryRow,
	): Promise<Claimed | "moved" | undefined> => {
		const started = clock();
		const target = targetOf(row.kind, row.target);
		// Still claimed when due: whoever ran it stopped before the mark. One
		// that ran out of attempts that way is not run again.
		if (
			target !== undefined &&
			row.claimedBy !== undefined &&
			row.attempts >= target.maxAttempts
		) {
			return (await bury(pass, row, started, "lease expired"))
				? "moved"
				: undefined;
		}
		if (target === undefined) {
			// Of a version this process is behind, or ahead of: left for another
			// one, and out of the way of the rest of the queue. Nothing was tried,
			// so it spends no attempt, and who ran it last stays written.
			const nextAt = nextAttempt(pass, UNKNOWN_TARGET_DELAY);
			row.change.dueAt(nextAt);
			if (!(await store(row))) return undefined;
			pass.report.failed++;
			log("warn", "delivery-unknown-target", row, started, { nextAt });
			return "moved";
		}
		const until = currentTime() + target.lease;
		// Before the handler: once it ran, nothing but the store may fail.
		const delay = target.backoff(row.attempts + 1);
		nextAttempt(pass, delay);
		row.change.attempts(row.attempts + 1);
		row.change.dueAt(iso(until));
		row.change.claimedBy(claimerOf());
		return (await store(row))
			? { row, target, until, delay, started, overdue: false }
			: undefined;
	};

	const handle = async (
		target: DeliveryTarget,
		message: DeliveryMessage,
		{
			queue,
			schedule,
			trace,
		}: {
			queue: string;
			schedule: string | undefined;
			trace: string | undefined;
		},
	): Promise<unknown> => {
		const span =
			tracer === undefined
				? undefined
				: startSpan(
						tracer,
						`delivery ${message.kind} ${message.target}`,
						{
							"afora.delivery.kind": message.kind,
							"afora.delivery.target": message.target,
							"afora.delivery.queue": queue,
							...(schedule === undefined
								? {}
								: { "afora.delivery.schedule": schedule }),
							"afora.delivery.attempt": message.attempt,
						},
						undefined,
						trace,
					);
		const run = async () => target.handle(message, span);
		try {
			const outcome = await (tracer === undefined || span === undefined
				? run()
				: runInSpan(tracer, span, run));
			endSpan(span);
			return outcome;
		} catch (error) {
			failSpan(span, error, ExceptionLayers.Event);
			throw error;
		}
	};

	/** Runs `beforeDrain`, telling each of its failures; does not reject. */
	const runBefore = async (pass: Pass, queue: string): Promise<void> => {
		try {
			await settings.beforeDrain?.(pass.now, (error, schedule) =>
				storeFailed(pass, queue, error, { schedule }),
			);
		} catch (error) {
			storeFailed(pass, queue, error);
		}
	};

	/** Runs a claimed delivery and marks it. Rejects only when the store fails. */
	const deliver = async (pass: Pass, claimed: Claimed) => {
		const { row, target, delay, started } = claimed;
		const { report } = pass;
		const lost = () => {
			report.lost++;
			log("warn", "delivery-lease-lost", row, started);
		};
		let failure: { readonly error: unknown } | undefined;
		let outcome: unknown;
		try {
			outcome = await handle(
				target,
				{
					id: row.id,
					kind: row.kind,
					queue: row.queue,
					target: row.target,
					payload: row.payload,
					...(row.key === undefined ? {} : { key: row.key }),
					attempt: row.attempts,
					maxAttempts: target.maxAttempts,
					createdAt: row.createdAt,
				},
				{
					queue: row.queue,
					schedule: scheduleOf(row),
					trace: row.trace,
				},
			);
		} catch (error) {
			failure = { error };
		}
		if (outcome === "stored") {
			slotsOf(row.queue).opened++;
			worker?.wake();
		}
		if (failure === undefined) {
			if (!(await end(pass, row, "done", removableAt))) return lost();
			warnOverdue(claimed);
			report.done++;
			// Of a scheduled job, the counts its answer gave.
			const summary =
				scheduleOf(row) !== undefined && typeof outcome === "object"
					? outcome
					: undefined;
			log("debug", "delivery-done", row, started, {
				...(target.sentTo === undefined ? {} : { sentTo: target.sentTo }),
				...(summary ? { summary } : {}),
			});
			return;
		}
		const { error } = failure;
		const text = errorTextOf(error);
		const note = lastErrorNoteOf(error);
		const kept = note === undefined ? text : errorTextOf(error, note);
		const rejected = safely(
			() => error instanceof Exception && error.is(DeliveryRejected),
			false,
		);
		if (rejected || row.attempts >= target.maxAttempts) {
			if (!(await bury(pass, row, started, text, kept))) lost();
			return;
		}
		const nextAt = nextAttempt(pass, delay);
		row.change.dueAt(nextAt);
		row.change.claimedBy(undefined);
		row.change.lastError(kept);
		if (!(await store(row))) return lost();
		warnOverdue(claimed);
		report.failed++;
		log("warn", "delivery-failed", row, started, { error: text, nextAt });
	};

	/** Claims and runs what is due in `queue`, without waiting for it to end. */
	const claimDue = async (pass: Pass, queue: string): Promise<void> => {
		const places = slotsOf(queue);
		const now = iso(pass.now);
		while (!pass.halted()) {
			const seen = places.opened;
			// Past those this process leaves alone, so that they never fill a read.
			forget();
			const rows = await reader.read({
				queue,
				status: "pending",
				count: BATCH + held.size + refused.size,
				passed: ({ dueAt }) => dueAt > now,
				halted: pass.halted,
			});
			const future = rows.findIndex(({ dueAt }) => dueAt > now);
			const due = future === -1 ? rows : rows.slice(0, future);
			let moved = 0;
			let failed = 0;
			for (const row of due) {
				if (leaves(row.id)) continue;
				// Claimed only with a place to run it, so that the lease covers the
				// handler and not a wait behind the others.
				if (!(await places.take(pass.halted))) {
					pass.report.more = true;
					return;
				}
				// Another pass of this process may have taken it meanwhile.
				if (leaves(row.id)) {
					places.release();
					continue;
				}
				let claimed: Claimed | "moved" | undefined;
				try {
					claimed = await claim(pass, row);
				} catch (error) {
					places.release();
					refused.set(row.id, currentTime() + REFUSED_DELAY);
					storeFailed(pass, queue, error, { id: row.id });
					// A store that refuses them all is down: no use going on.
					if (++failed === BATCH) {
						pass.report.more = true;
						return;
					}
					continue;
				}
				if (claimed !== undefined) moved++;
				if (claimed === undefined || claimed === "moved") {
					places.release();
					continue;
				}
				held.set(row.id, claimed);
				track(
					deliver(pass, claimed)
						.catch((error: unknown) =>
							storeFailed(pass, queue, error, { id: row.id }),
						)
						.finally(() => {
							held.delete(row.id);
							places.release();
						}),
					active,
					pass.running,
				);
			}
			if (places.opened !== seen) continue;
			if (due.length < BATCH) {
				// Short because it was told to stop, or because there are no more.
				if (pass.halted()) break;
				return;
			}
			// A full read with nothing to claim is of rows others took, or late:
			// reading it again now would give the same, but there may be more.
			if (moved === 0 && failed === 0) {
				pass.report.more = true;
				return;
			}
		}
		pass.report.more = true;
	};

	/**
	 * Goes through the deliveries of `queue` that ended, in `status`: lets go
	 * what still waits for one, and removes those that are done and whose
	 * retention is over.
	 */
	const cleanEnded = async (
		pass: Pass,
		queue: string,
		status: "done" | "dead",
	): Promise<void> => {
		const now = iso(pass.now);
		const passed = (row: DeliveryRow) =>
			status === "done" ? row.dueAt > now : row.claimedBy === undefined;
		/** Those whose next cannot be let go yet, left for the next pass. */
		const owing = new Set<string>();
		while (!pass.halted()) {
			const count = BATCH + owing.size;
			const rows = await reader.read({
				queue,
				status,
				count,
				passed,
				halted: pass.halted,
			});
			const before = owing.size;
			let moved = 0;
			for (const row of rows) {
				if (passed(row)) return;
				if (owing.has(row.id)) continue;
				try {
					if (row.claimedBy !== undefined) {
						if (!(await letNextGo(pass, row))) {
							owing.add(row.id);
							continue;
						}
						// One that was discarded meanwhile has a date of its own.
						if (status === "dead" || Date.parse(row.dueAt) === 0) {
							row.change.dueAt(
								status === "dead" ? iso(currentTime()) : removableAt(),
							);
							row.change.claimedBy(undefined);
							await store(row);
							moved++;
							continue;
						}
					}
					await repository.delete(row);
					pass.report.removed++;
					moved++;
				} catch (error) {
					// Unless another worker removed it.
					if (!isStale(error)) storeFailed(pass, queue, error, { id: row.id });
				}
			}
			if (rows.length < count) return;
			if (moved === 0 && owing.size === before) return;
		}
		pass.report.more = true;
	};

	const clean = async (pass: Pass, queue: string): Promise<void> => {
		await cleanEnded(pass, queue, "dead");
		await cleanEnded(pass, queue, "done");
	};

	const passOf = (halted: () => boolean): Pass => ({
		now: currentTime(),
		halted,
		report: { done: 0, failed: 0, dead: 0, lost: 0, removed: 0, more: false },
		running: new Set(),
		failures: [],
	});

	/** One queue of a `drain`: until what it ran ended, and let nothing else go. */
	const drainQueue = async (pass: Pass, queue: string): Promise<void> => {
		const places = slotsOf(queue);
		for (;;) {
			const seen = places.opened;
			await claimDue(pass, queue);
			while (pass.running.size > 0 && places.opened === seen) {
				await Promise.race(pass.running);
			}
			if (places.opened !== seen && !pass.halted()) continue;
			await clean(pass, queue);
			// It may have let one go, whose turn has come.
			if (places.opened === seen || pass.halted()) return;
		}
	};

	const deadOf = async (id: string, action: string): Promise<DeliveryRow> => {
		const row = await repository.findById(id);
		if (row === undefined) {
			throw new RepositoryEntityNotFound({ source, details: { id } });
		}
		if (row.status !== "dead") {
			fail(
				`Cannot ${action} the delivery ${id}: it is ${row.status}, not dead.`,
			);
		}
		return row;
	};

	return {
		async drain(options = {}) {
			const names = chosen(options.queues);
			const limit = limitOf(options.until);
			const own = session;
			const pass = passOf(() => own.stopped || limit?.over() === true);
			const ended = new AbortController();
			if (limit !== undefined) {
				watch(limit, ended.signal).catch((error: unknown) =>
					storeFailed(pass, names.join(", "), error),
				);
			}
			const work = (async () => {
				await runBefore(pass, names.join(", "));
				await Promise.all(
					names.map((queue) =>
						drainQueue(pass, queue).catch((error: unknown) =>
							storeFailed(pass, queue, error),
						),
					),
				);
				while (pass.running.size > 0) await Promise.all(pass.running);
			})();
			track(work, active);
			await work;
			ended.abort();
			if (pass.failures.length > 0) throw pass.failures[0];
			return Object.freeze({ ...pass.report });
		},

		start(options = {}) {
			const names = chosen(options.queues);
			const every = durationOf("every", options.every ?? EVERY, 1);
			if (worker !== undefined) {
				fail("The worker runs already: stop it before starting another.");
			}
			const own = session;
			const halted = () => own.stopped;
			/** The queues whose pass has not ended: a full one does not hold the others. */
			const busy = new Set<string>();
			let cleaned = Number.NEGATIVE_INFINITY;
			worker = workerOf({
				every,
				wait,
				tick: async () => {
					const pass = passOf(halted);
					// Tracked, so that a stop waits for what it stores.
					const before = runBefore(pass, names.join(", "));
					track(before, active);
					await before;
					const cleans = pass.now - cleaned >= CLEAN_EVERY;
					if (cleans) cleaned = pass.now;
					for (const queue of names) {
						if (busy.has(queue) || halted()) continue;
						busy.add(queue);
						track(
							(async () => {
								try {
									await claimDue(pass, queue);
									if (cleans) await clean(pass, queue);
								} catch (error) {
									storeFailed(pass, queue, error);
								} finally {
									busy.delete(queue);
								}
							})(),
							active,
						);
					}
				},
			});
		},

		async stop(options = {}) {
			const grace = durationOf("grace", options.grace ?? GRACE, 0);
			session.stopped = true;
			session = { stopped: false };
			worker?.stop();
			worker = undefined;
			for (const each of slots.values()) each.wake();
			if (active.size === 0) return;
			const timer = new AbortController();
			const ended = await Promise.race([
				(async () => {
					while (active.size > 0) await Promise.all(active);
					return true;
				})(),
				wait(grace, timer.signal).then(() => false),
			]);
			timer.abort();
			if (!ended) {
				writeLog(logger, "warn", "delivery-stop-timeout", {
					running: held.size,
				});
			}
		},

		async retry(id) {
			const row = await deadOf(id, "retry");
			row.change.status("pending");
			row.change.claimedBy(undefined);
			row.change.attempts(0);
			row.change.dueAt(iso(currentTime()));
			await repository.update(row);
			worker?.wake();
		},

		async discard(id) {
			const row = await deadOf(id, "discard");
			// Marked, not deleted: a delete does not check the version, and could
			// take a delivery that was just retried.
			row.change.status("done");
			// The next pass removes it, which frees its key; that of a tick stays
			// taken, or the schedule would store the tick again.
			row.change.dueAt(
				scheduleOf(row) === undefined ? iso(currentTime()) : removableAt(),
			);
			await repository.update(row);
		},
	};
}
