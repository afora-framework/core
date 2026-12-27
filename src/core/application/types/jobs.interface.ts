import type { JobHandle } from "../../delivery/job";
import type {
	QueueBackend,
	QueueCapabilities,
} from "../../delivery/types/queue.interface";
import type { EntityDuration } from "../../entity/types/entity.interface";
import type { FormulaOrigin } from "../../formula/types/formula.interface";
import type { JsonValue } from "../../json";
import type { AnyUseCaseClass, UseCaseInput } from "../../use-case/use-case";

/** A queue: how many of its deliveries run at once in each process, and where they wait. @experimental */
export interface QueueSettings {
	/** @default 5 */
	readonly concurrency?: number;
	/**
	 * What holds its jobs, such as `sqsQueue({ url })` of `@afora/sqs`; the
	 * database of `delivery` without one. `app.queues` runs them. The backend
	 * owns the attempts, so its jobs have no `maxAttempts`, `lease` or
	 * `backoff`, and it holds jobs only: no event of a policy or a subscription.
	 */
	readonly backend?: QueueBackend;
}

/**
 * A job of `applicationOf({ jobs })`: a use case, or an operation of a
 * command, run outside the request. @experimental
 */
export interface JobSettings {
	/**
	 * The use case it runs, or `"<Command>.<operation>"`. Prefer an operation:
	 * it has the transaction of its command, and its events are handled.
	 */
	readonly run: AnyUseCaseClass | `${string}.${string}`;
	/**
	 * The queue it waits in, a key of `queues`.
	 *
	 * @default "default"
	 */
	readonly queue?: string;
	/**
	 * How many times it is tried before it is dead. Like `lease` and
	 * `backoff`, not with a queue that has a `backend`.
	 *
	 * @default 10
	 */
	readonly maxAttempts?: number;
	/**
	 * How long one attempt may take. It is not renewed: past it, another
	 * process may run the job too.
	 *
	 * @default { minutes: 5 }
	 */
	readonly lease?: EntityDuration;
	/**
	 * The wait after a failure: `first` (10 seconds), then `factor` (2) times
	 * the one before it, up to `max` (1 hour).
	 */
	readonly backoff?: {
		readonly first?: EntityDuration;
		readonly factor?: number;
		readonly max?: EntityDuration;
	};
	/**
	 * The context of what it runs, as JSON: a job has no user to give it.
	 * Required when a key of that context is. `"$input.<key>"` takes a required
	 * key of the input, so whoever enqueues the job chooses it; `{ literal }`
	 * is a text that starts with `$`.
	 */
	readonly context?: Readonly<Record<string, unknown>>;
}

/** The `jobs` of `applicationOf`, by name. @experimental */
export type JobCollection = Readonly<Record<string, JobSettings>>;

/** How `describe` gives a queue of the top level `queues`. @experimental */
export interface QueueDescription extends Omit<QueueSettings, "backend"> {
	/** The application that declared it. */
	readonly from: string;
	/** Present only for a queue with a `backend`. */
	readonly backend?: {
		/** The name a catalog knows it by. */
		readonly use: string;
		readonly options: Readonly<Record<string, JsonValue>>;
		/** Present when it was given what JSON cannot say. */
		readonly opaque?: true;
		readonly capabilities: QueueCapabilities;
	};
}

/** How `describe` gives a job: what it runs by name, and only what it declares. @experimental */
export interface JobDescription extends Omit<JobSettings, "run"> {
	/** The application that declared it. */
	readonly from: string;
	/** The name of a use case, or `"<Command>.<operation>"`. */
	readonly run: string;
	/** The formula it comes from; present only for one of a formula. */
	readonly origin?: FormulaOrigin;
}

/** The input of what a job runs, `Commands` being those of its application. */
type JobInput<Run, Commands> = Run extends AnyUseCaseClass
	? UseCaseInput<Run>
	: Run extends `${infer Command}.${infer Operation}`
		? Command extends keyof Commands
			? Commands[Command] extends { readonly useCases: infer UseCases }
				? Operation extends keyof UseCases
					? UseCases[Operation] extends AnyUseCaseClass
						? UseCaseInput<UseCases[Operation]>
						: unknown
					: unknown
				: unknown
			: unknown
		: unknown;

/** `app.jobs`: what enqueues each job, by name. @internal */
export type JobHandles<Jobs extends JobCollection, Commands> = {
	readonly [Name in keyof Jobs]: JobHandle<
		JobInput<Jobs[Name]["run"], Commands>
	>;
};
