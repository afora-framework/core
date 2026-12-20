import type { EntityDuration } from "../entity/types/entity.interface";
import { Kind } from "../symbols/kind";
import type { ExecutionScope } from "../use-case/scope";
import type { AnyUseCaseClass, UseCaseInput } from "../use-case/use-case";
import { InvalidDeliveryRequest } from "./engine-exceptions";
import type { DeliveryReceipt } from "./types/delivery.interface";

/** When a job runs, and what keeps it from being stored twice. */
export interface JobEnqueueOptions {
	/** How long it waits before it may run: `{ minutes: 5 }`. Not with `at`. */
	readonly delay?: EntityDuration | undefined;
	/**
	 * When it may run: a `Date`, or ISO 8601 text with its offset; now, for a
	 * date that has passed. Not with `delay`.
	 */
	readonly at?: Date | string | undefined;
	/**
	 * Stores it once: while a job of the same name and key is stored, another
	 * is not, and `enqueue` gives the one that is there.
	 */
	readonly key?: string | undefined;
}

/** Asks for a job: what a use case gets for `jobOf`, and `app.jobs.<name>`. */
export interface JobHandle<Input = unknown> {
	/**
	 * Checks `input` by the blueprint of the use case and stores the job,
	 * which the engine of `app.deliveries` runs later.
	 *
	 * @returns the id of the job, and `stored: false` when its `key` was taken.
	 */
	enqueue(
		// biome-ignore lint/complexity/noBannedTypes: whether every key is optional
		...args: {} extends Input
			? [input?: Input, options?: JobEnqueueOptions]
			: [input: Input, options?: JobEnqueueOptions]
	): Promise<DeliveryReceipt>;
}

/** A job a use case depends on, made by {@link jobOf}. */
export interface JobReference<
	UseCase extends AnyUseCaseClass = AnyUseCaseClass,
> {
	readonly [Kind]: "job";
	/** Its name in the `jobs` of the application. */
	readonly name: string;
	/** The use case it runs, which types and checks its input. */
	readonly useCase: UseCase;
}

/** What `enqueue` of the dependency on the job of `UseCase` takes. @internal */
export type JobHandleOf<UseCase extends AnyUseCaseClass> = JobHandle<
	UseCaseInput<UseCase>
>;

/**
 * A dependency on the job `name` of the application, which runs `useCase`:
 * `dependencies: { receipts: jobOf("sendReceipt", SendReceipt) }` makes
 * `receipts.enqueue(input, { delay, at, key })` store the job, in the
 * transaction of the call when it has one. `applicationOf` refuses a name
 * that is not in its `jobs`, or a job that runs another use case.
 */
export function jobOf<const UseCase extends AnyUseCaseClass>(
	name: string,
	useCase: UseCase,
): JobReference<UseCase> {
	if (
		typeof name !== "string" ||
		name === "" ||
		(useCase as { readonly [Kind]?: unknown } | undefined)?.[Kind] !==
			"use-case"
	) {
		throw new InvalidDeliveryRequest({
			source: "jobOf",
			details: {
				reason: "Expected the name of a job and the use case it runs.",
			},
		});
	}
	const reference: JobReference<UseCase> = Object.freeze({
		[Kind]: "job" as const,
		name,
		useCase,
	});
	references.add(reference);
	return reference;
}

const references = new WeakSet<object>();

/** Whether `value` was made by {@link jobOf}. @internal */
export function isJobReference(value: unknown): value is JobReference {
	return typeof value === "object" && value !== null && references.has(value);
}

/** Whether `value` can stand for a job (an override in `execute`). @internal */
export function isJobHandle(value: unknown): value is JobHandle {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { readonly enqueue?: unknown }).enqueue === "function"
	);
}

/** Stores a job of an application; with `scope`, in the transaction of the call. @internal */
export type JobEnqueuer = (
	name: string,
	input: unknown,
	options: JobEnqueueOptions | undefined,
	scope: ExecutionScope | undefined,
) => Promise<DeliveryReceipt>;

/**
 * Key of the use case classes an application binds that carries what stores
 * its jobs. Not exported by the package.
 */
export const ApplicationJobsKey: unique symbol = Symbol(
	"afora.application.jobs",
);

/** What stores the jobs of the application that bound `owner`. @internal */
export function jobEnqueuerOf(owner: unknown, source: string): JobEnqueuer {
	const enqueue = (
		owner as { readonly [ApplicationJobsKey]?: JobEnqueuer } | undefined
	)?.[ApplicationJobsKey];
	if (enqueue !== undefined) return enqueue;
	throw new InvalidDeliveryRequest({
		source,
		details: {
			reason:
				"A job is stored by an application: run the use case through one that declares it in its jobs.",
		},
	});
}
