import type { JsonValue } from "../../json";
import type { ILogger } from "../../logger/logger";
import type { ITracer, ITraceSpan } from "../../tracing/tracing";
import type {
	DeliveryKind,
	DeliveryMessage,
	DeliveryStatus,
} from "./delivery.interface";

/** A stored delivery, as the engine reads and changes it. */
export interface DeliveryRow {
	readonly id: string;
	readonly kind: DeliveryKind;
	readonly queue: string;
	readonly target: string;
	readonly status: DeliveryStatus;
	readonly dueAt: string;
	/** How many times it was claimed. */
	readonly attempts: number;
	readonly payload: JsonValue;
	readonly key?: string | undefined;
	/** The next delivery of its chain. */
	readonly next?: string | undefined;
	/**
	 * Who runs it, while it runs. On one that is done or dead: who ended it, as
	 * long as the next of its chain was not let go.
	 */
	readonly claimedBy?: string | undefined;
	readonly lastError?: string | undefined;
	/** The `id` of the span that stored it, when the entity has the key. */
	readonly trace?: string | undefined;
	readonly createdAt: string;
	readonly version: number;
	readonly change: {
		status(value: DeliveryStatus): unknown;
		dueAt(value: string): unknown;
		attempts(value: number): unknown;
		claimedBy(value: string | undefined): unknown;
		lastError(value: string | undefined): unknown;
	};
}

/** What a delivery is created from. */
export interface DeliveryRowInput {
	readonly kind: DeliveryKind;
	readonly queue: string;
	readonly target: string;
	readonly status: DeliveryStatus;
	readonly dueAt: string;
	readonly attempts: number;
	readonly payload: JsonValue;
	readonly key?: string;
	readonly next?: string;
	readonly trace?: string;
}

/** The part of a repository of deliveries the engine and the writer use. */
export interface DeliveryRepository {
	findById(id: string): Promise<DeliveryRow | undefined>;
	findByKey(key: string): Promise<DeliveryRow | undefined>;
	findMany(query: {
		readonly where: {
			readonly queue: string;
			readonly status: DeliveryStatus;
		};
		readonly orderBy: readonly [{ readonly key: "dueAt" }];
		readonly limit: number;
		readonly offset?: number;
	}): Promise<readonly DeliveryRow[]>;
	create(input: DeliveryRowInput): Promise<DeliveryRow>;
	/** Writes only when the stored version is the one `row` was read with. */
	update(row: DeliveryRow): Promise<unknown>;
	delete(row: DeliveryRow | string): Promise<unknown>;
}

/** What handles the deliveries of one target. */
export interface DeliveryTarget {
	readonly maxAttempts: number;
	/** For how long a delivery is held while it runs, in milliseconds. */
	readonly lease: number;
	/** The milliseconds until the next attempt, given the one that failed. */
	readonly backoff: (attempt: number) => number;
	/**
	 * The backend it hands its deliveries to, which runs them later: one that
	 * is done was sent, not run.
	 */
	readonly sentTo?: string;
	/**
	 * Resolves: done. Rejects: failed; with `DeliveryRejected`, dead at once.
	 * `span` is that of the attempt, the parent of what it runs. `"stored"`
	 * says that it stored other deliveries that are due, for the same pass.
	 */
	handle(message: DeliveryMessage, span?: ITraceSpan): Promise<unknown>;
}

/** How many deliveries of a queue run at once, in one process. */
export interface DeliveryQueueSettings {
	/** @default 5 */
	readonly concurrency?: number;
}

/** What `deliveryEngineOf` takes. */
export interface DeliveryEngineSettings {
	/** Names the engine in its errors and in `claimedBy`. */
	readonly source: string;
	readonly repository: DeliveryRepository;
	readonly queues: Readonly<Record<string, DeliveryQueueSettings>>;
	/** What handles a target, or `undefined` when this process does not know it. */
	readonly targetOf: (
		kind: DeliveryKind,
		target: string,
	) => DeliveryTarget | undefined;
	/** The milliseconds a finished delivery is kept. */
	readonly retention: number;
	/**
	 * Runs before each pass, with its time: what enqueues by date does it here,
	 * and gives `failed` each schedule whose tick the store did not take.
	 */
	readonly beforeDrain?: (
		now: number,
		failed: (error: unknown, schedule: string) => void,
	) => Promise<void>;
	readonly logger: ILogger;
	readonly tracer?: ITracer;
	/**
	 * Waits `ms`, or less when `signal` aborts: between the passes of the
	 * worker, and for `stop` to give up. A timer by default.
	 */
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** What `drain` takes. */
export interface DeliveryDrainOptions {
	/** The queues to drain; all of them by default. */
	readonly queues?: readonly string[];
	/**
	 * Claims nothing from then on, for a platform that limits how long a call
	 * runs: a date, epoch milliseconds, or a function that says when to stop.
	 */
	readonly until?: Date | number | (() => boolean);
}

/** What `start` takes. */
export interface DeliveryStartOptions {
	/** The queues to work; all of them by default. */
	readonly queues?: readonly string[];
	/**
	 * Milliseconds between two reads of a queue.
	 *
	 * @default 1000
	 */
	readonly every?: number;
}

/** What `stop` takes. */
export interface DeliveryStopOptions {
	/**
	 * Milliseconds to wait for the deliveries that are running.
	 *
	 * @default 25000
	 */
	readonly grace?: number;
}

/** What a pass did. */
export interface DeliveryReport {
	/** Delivered. */
	readonly done: number;
	/** Failed, and scheduled again. */
	readonly failed: number;
	/** Given up on. */
	readonly dead: number;
	/** Run here, but taken by another worker once their lease ended. */
	readonly lost: number;
	/** Finished deliveries removed after the retention. */
	readonly removed: number;
	/**
	 * Whether more may be due: it stopped before the end, by `until` or `stop`,
	 * or a full read gave nothing it could claim. Wait before another call
	 * when this one did nothing.
	 */
	readonly more: boolean;
}

/** Runs the stored deliveries of an application: `app.deliveries`. */
export interface DeliveryEngine {
	/**
	 * One pass: delivers what is due now, and gives what it did. What a cron
	 * or a function of a serverless platform calls. Rejects when the store
	 * fails, once the deliveries that were running end.
	 */
	drain(options?: DeliveryDrainOptions): Promise<DeliveryReport>;
	/**
	 * Delivers in the background until `stop()`, or the `stop()` of the
	 * application. For a process that stays up; nothing else turns it on.
	 */
	start(options?: DeliveryStartOptions): void;
	/** Claims nothing more, and waits for the deliveries that are running. */
	stop(options?: DeliveryStopOptions): Promise<void>;
	/** Gives a dead delivery all its attempts again, from now. */
	retry(id: string): Promise<void>;
	/** Gives up a dead delivery for good: the next pass removes it, which frees its key. */
	discard(id: string): Promise<void>;
}
