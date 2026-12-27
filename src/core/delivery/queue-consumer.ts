import { currentTime } from "../clock";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import {
	clock,
	elapsed,
	type ILogger,
	type LogLevel,
	writeLog,
} from "../logger/logger";
import {
	endSpan,
	failSpan,
	type ITracer,
	type ITraceSpan,
	runInSpan,
	startSpan,
} from "../tracing/tracing";
import { errorTextOf, safely } from "./engine";
import { InvalidDeliveryRequest } from "./engine-exceptions";
import { DeliveryRejected } from "./exceptions";
import type {
	QueueBackend,
	QueueConsumer,
	QueueDrainOptions,
	QueueMessage,
	QueueReport,
} from "./types/queue.interface";
import { timerWait } from "./worker";

/** How many messages of a queue run at once, unless it says. */
const CONCURRENCY = 5;
/** How long one receive waits for a message, in milliseconds. */
const LONG_POLL = 20_000;
/** The default milliseconds `stop` waits for what is running. */
const GRACE = 25_000;
/** The wait after a receive that failed, or that gave nothing without waiting: doubled up to the longest. */
const FIRST_WAIT = 1000;
const LONGEST_WAIT = 60_000;
/** The longest wait a timer takes. */
const MAX_TIMER = 2 ** 31 - 1;

/** What a message asks for, once read. @internal */
export interface QueueWork {
	/** A job of the application, or a message of another system. */
	readonly kind: "job" | "message";
	/** The id of the delivery: the same on every attempt. */
	readonly id: string;
	readonly target: string;
	/** The span that sent it. */
	readonly trace?: string;
	/** Resolves: done. Rejects: failed; with `DeliveryRejected`, no attempt can do it. */
	run(attempt: number, span: ITraceSpan | undefined): Promise<unknown>;
}

/** What `queueConsumerOf` takes. @internal */
export interface QueueConsumerSettings {
	readonly source: string;
	readonly queues: ReadonlyMap<
		string,
		{ readonly backend: QueueBackend; readonly concurrency?: number }
	>;
	/**
	 * Reads a message of `queue`. Throws `DeliveryRejected` for one that means
	 * nothing; `undefined` for a target this process does not have, which
	 * another one may.
	 */
	readonly workOf: (
		queue: string,
		message: QueueMessage,
	) => QueueWork | undefined;
	readonly logger: ILogger;
	readonly tracer?: ITracer;
	/** Waits `ms`, or less when `signal` aborts. A timer by default. */
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

type Outcome = "done" | "failed" | "rejected";

/** A queue, with what runs of it in this process. */
interface Lane {
	readonly name: string;
	readonly backend: QueueBackend;
	readonly limit: number;
	/** Shared by every pass, so that the queue never runs more than its limit. */
	readonly running: Set<Promise<unknown>>;
}

/**
 * Receives the messages of the queues that have a backend and runs them. The
 * backend counts the attempts: a message that fails is left, and comes back
 * once it is no longer held; one that runs for long is held for longer.
 * @internal
 */
export function queueConsumerOf(
	settings: QueueConsumerSettings,
): QueueConsumer {
	const { source, workOf, logger, tracer } = settings;
	const wait = settings.wait ?? timerWait;
	const lanes = new Map<string, Lane>(
		[...settings.queues].map(([name, { backend, concurrency }]) => [
			name,
			{
				name,
				backend,
				limit: concurrency ?? CONCURRENCY,
				running: new Set(),
			},
		]),
	);
	/** What `stop` waits for: the messages that run, and the receives. */
	const active = new Set<Promise<unknown>>();
	/** Replaced by `stop`; aborted, nothing more is received or started. */
	let session = new AbortController();
	/** Replaced by a `stop` that gave up: what still runs is held no longer. */
	let holding = new AbortController();
	let started = false;

	const fail = (reason: string): never => {
		throw new InvalidDeliveryRequest({ source, details: { reason } });
	};
	const chosen = (given: readonly string[] | undefined): readonly Lane[] =>
		given === undefined
			? [...lanes.values()]
			: [...new Set(given)].map(
					(name) =>
						lanes.get(name) ??
						fail(
							`No queue "${name}" with a backend: expected ${[...lanes.keys()].join(", ") || "none"}.`,
						),
				);
	const overOf = (until: QueueDrainOptions["until"]): (() => boolean) => {
		if (until === undefined) return () => false;
		if (typeof until === "function") return until;
		const deadline = until instanceof Date ? until.getTime() : until;
		if (typeof deadline !== "number" || Number.isNaN(deadline)) {
			fail("Expected until to be a Date, epoch milliseconds or a function.");
		}
		return () => currentTime() >= deadline;
	};
	const track = <Value>(
		work: Promise<Value>,
		...sets: Set<Promise<unknown>>[]
	): Promise<Value> => {
		for (const set of sets) set.add(work);
		const forget = () => {
			for (const set of sets) set.delete(work);
		};
		work.then(forget, forget);
		return work;
	};

	/** Keeps the message held until `ended`. */
	const keepHeld = async (
		{ name, backend }: Lane,
		message: QueueMessage,
		ended: AbortSignal,
	): Promise<void> => {
		if (!(message.heldFor > 0)) return;
		const every = Math.min(Math.max(1, message.heldFor / 2), MAX_TIMER);
		for (;;) {
			await wait(every, ended);
			if (ended.aborted) return;
			try {
				await backend.extend(message);
			} catch (error) {
				writeLog(logger, "warn", "queue-extend-failed", {
					queue: name,
					message: message.id,
					error: errorTextOf(error),
				});
			}
		}
	};

	/** Runs `work` in a span of its own. */
	const runWork = async (
		{ name }: Lane,
		{ attempt }: QueueMessage,
		work: QueueWork,
	): Promise<void> => {
		const span =
			tracer === undefined
				? undefined
				: startSpan(
						tracer,
						`delivery ${work.kind} ${work.target}`,
						{
							"afora.delivery.kind": work.kind,
							"afora.delivery.target": work.target,
							"afora.delivery.queue": name,
							"afora.delivery.attempt": attempt,
						},
						undefined,
						work.trace,
					);
		const run = async () => work.run(attempt, span);
		try {
			await (tracer === undefined || span === undefined
				? run()
				: runInSpan(tracer, span, run));
			endSpan(span);
		} catch (error) {
			failSpan(span, error, ExceptionLayers.Event);
			throw error;
		}
	};

	/**
	 * Runs one message and settles it; does not reject. `settles` is false when
	 * the platform that received it removes what did not fail.
	 */
	const handle = async (
		lane: Lane,
		message: QueueMessage,
		settles: boolean,
	): Promise<Outcome> => {
		const { name, backend } = lane;
		const from = clock();
		let work: QueueWork | undefined;
		const log = (
			level: LogLevel,
			event: string,
			more: Readonly<Record<string, unknown>> = {},
		) =>
			// Never the body, nor what an unread message says of itself.
			writeLog(logger, level, event, {
				queue: name,
				message: message.id,
				...(work === undefined ? {} : { id: work.id, target: work.target }),
				attempt: message.attempt,
				ms: elapsed(from),
				...more,
			});
		/** Settles the message; a failure means that it comes back. */
		const settle = async <Value>(
			call: () => Promise<Value>,
		): Promise<Value | undefined> => {
			try {
				return await call();
			} catch (error) {
				log("error", "queue-settle-failed", { error: errorTextOf(error) });
				return undefined;
			}
		};
		const ended = new AbortController();
		const kept = keepHeld(
			lane,
			message,
			AbortSignal.any([ended.signal, holding.signal]),
		);
		try {
			work = workOf(name, message);
			if (work === undefined) {
				log("warn", "queue-unknown-target");
				return "failed";
			}
			await runWork(lane, message, work);
		} catch (error) {
			const text = errorTextOf(error);
			const rejected = safely(
				() => error instanceof Exception && error.is(DeliveryRejected),
				false,
			);
			if (!rejected) {
				log("warn", "queue-failed", { error: text });
				return "failed";
			}
			const moved = await settle(() => backend.reject(message));
			log("error", "queue-rejected", { error: text, kept: moved === true });
			return moved === true ? "rejected" : "failed";
		} finally {
			ended.abort();
			await kept;
		}
		if (settles) await settle(() => backend.done(message));
		log("debug", "queue-done");
		return "done";
	};

	/** Resolves when a message of `lane` ends, or `signal` aborts. */
	const nextFree = async (lane: Lane, signal: AbortSignal): Promise<void> => {
		if (signal.aborted) return;
		let end = () => {};
		const stopped = new Promise<void>((resolve) => {
			end = () => resolve();
			signal.addEventListener("abort", end, { once: true });
		});
		await Promise.race([stopped, ...lane.running]);
		signal.removeEventListener("abort", end);
	};

	/** Receives up to the places that are free, and starts what came. */
	const receive = async (
		lane: Lane,
		waitFor: number,
		signal: AbortSignal,
		ended: (outcome: Outcome) => void = () => {},
	): Promise<number> => {
		const { backend, limit, running } = lane;
		const messages = await track(
			backend.receive({ max: limit - running.size, wait: waitFor, signal }),
			active,
		);
		const back: Promise<void>[] = [];
		for (const message of messages) {
			// Another pass may have taken the place while this one waited.
			if (signal.aborted || running.size >= limit) {
				back.push(giveBack(lane, message));
				continue;
			}
			track(handle(lane, message, true).then(ended), active, running);
		}
		await track(Promise.all(back), active);
		return messages.length;
	};
	const giveBack = async (
		{ name, backend }: Lane,
		message: QueueMessage,
	): Promise<void> => {
		try {
			await backend.release(message);
		} catch (error) {
			// It comes back by itself, only later.
			writeLog(logger, "warn", "queue-settle-failed", {
				queue: name,
				message: message.id,
				error: errorTextOf(error),
			});
		}
	};
	const receiveFailed = (queue: string, error: unknown) =>
		writeLog(logger, "error", "queue-receive-failed", {
			queue,
			error: errorTextOf(error),
		});

	const worker = async (lane: Lane, signal: AbortSignal): Promise<void> => {
		let pause = FIRST_WAIT;
		while (!signal.aborted) {
			if (lane.running.size >= lane.limit) {
				await nextFree(lane, signal);
				continue;
			}
			const from = clock();
			try {
				const count = await receive(lane, LONG_POLL, signal);
				pause = FIRST_WAIT;
				// A backend that does not wait would be asked without a pause.
				if (count > 0 || elapsed(from) >= FIRST_WAIT) continue;
			} catch (error) {
				if (signal.aborted) return;
				receiveFailed(lane.name, error);
			}
			await wait(pause, signal);
			pause = Math.min(pause * 2, LONGEST_WAIT);
		}
	};

	return {
		start(options = {}) {
			const wanted = chosen(options.queues);
			if (started) {
				fail("The queues are worked already: stop them before starting again.");
			}
			if (wanted.length === 0) return;
			started = true;
			const { signal } = session;
			for (const lane of wanted) track(worker(lane, signal), active);
		},

		async stop(options = {}) {
			const grace = options.grace ?? GRACE;
			if (!(grace >= 0 && grace <= MAX_TIMER)) {
				fail(`Expected grace to be milliseconds, from 0 to ${MAX_TIMER}.`);
			}
			session.abort();
			session = new AbortController();
			started = false;
			if (active.size === 0) return;
			const timer = new AbortController();
			const ended = await Promise.race([
				(async () => {
					while (active.size > 0) await Promise.allSettled(active);
					return true;
				})(),
				wait(grace, timer.signal).then(() => false),
			]);
			timer.abort();
			if (ended) return;
			// Another process may have them, once they are no longer held.
			holding.abort();
			holding = new AbortController();
			writeLog(logger, "warn", "queue-stop-timeout", {
				running: [...lanes.values()].reduce(
					(sum, { running }) => sum + running.size,
					0,
				),
			});
		},

		async drain(options = {}) {
			const wanted = chosen(options.queues);
			const over = overOf(options.until);
			const { signal } = session;
			const report = { done: 0, failed: 0, rejected: 0 };
			const drainLane = async (lane: Lane): Promise<void> => {
				const own = new Set<Promise<unknown>>();
				try {
					while (!signal.aborted && !over()) {
						if (lane.running.size >= lane.limit) {
							await nextFree(lane, signal);
							continue;
						}
						const before = new Set(lane.running);
						const count = await receive(lane, 0, signal, (outcome) => {
							report[outcome]++;
						});
						for (const one of lane.running) if (!before.has(one)) own.add(one);
						if (count > 0) continue;
						// What ran may have sent more.
						if (own.size === 0) return;
						await Promise.all(own);
						own.clear();
					}
				} finally {
					await Promise.all(own);
				}
			};
			const ended = await Promise.allSettled(
				wanted.map((lane) =>
					drainLane(lane).catch((error: unknown) => {
						receiveFailed(lane.name, error);
						throw error;
					}),
				),
			);
			for (const one of ended) if (one.status === "rejected") throw one.reason;
			return Object.freeze(report) as QueueReport;
		},

		async deliver(event, options = {}) {
			const over = overOf(options.until);
			const { signal } = session;
			for (const lane of lanes.values()) {
				const messages = lane.backend.messagesOf?.(event);
				if (messages === undefined) continue;
				const failed: string[] = [];
				for (const message of messages) {
					while (
						lane.running.size >= lane.limit &&
						!signal.aborted &&
						!over()
					) {
						await nextFree(lane, signal);
					}
					if (signal.aborted || over()) {
						failed.push(message.id);
						continue;
					}
					track(
						handle(lane, message, false).then((outcome) => {
							if (outcome === "failed") failed.push(message.id);
						}),
						active,
						lane.running,
					);
				}
				await Promise.all(lane.running);
				return Object.freeze({ failed: Object.freeze(failed) });
			}
			return fail("The event is not of a queue of the application.");
		},
	};
}
