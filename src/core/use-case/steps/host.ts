import type { CurrentDeliveryInfo } from "../../delivery/current";
import type { JobEnqueueOptions } from "../../delivery/job";
import type { DeliveryReceipt } from "../../delivery/types/delivery.interface";
import type { TraceAttributes } from "../../tracing/tracing";

/** What the span of a step tells of how it ended, when it did not fail. */
export interface StepEnding {
	/** It did nothing, by its own declaration. */
	readonly skipped?: true;
	/** The name of the error it went on after. */
	readonly handled?: string;
}

/** What the steps of a use case reach beyond its dependencies. */
export interface StepHost {
	/** The delivery the call runs for: `$delivery`. */
	readonly delivery: CurrentDeliveryInfo | undefined;
	/** Stores a job of the application, in the transaction of the call. */
	readonly enqueue: (
		job: string,
		input: unknown,
		options: JobEnqueueOptions,
	) => Promise<DeliveryReceipt>;
	/**
	 * Runs `run`, one attempt of a step: in a transaction of its own inside the
	 * one of the call, when it has one, and when it fails, without the events
	 * it collected. The entities it changed are then as they were before it, as
	 * their rows are (without `AsyncLocalStorage`, those reached from what `held`
	 * gives); without a transaction they stay as the attempt left them.
	 */
	readonly attempt: <Result>(
		run: () => Promise<Result>,
		held: () => readonly unknown[],
	) => Promise<Result>;
	/**
	 * Why a step cannot run again in the transaction of the call: a write came
	 * before, or its provider has no transaction inside another. `undefined`
	 * when it can, and without a transaction.
	 */
	readonly retryRefusal: () => string | undefined;
	/**
	 * Runs the list of a `try`: in a transaction as an `attempt`, so that what
	 * it did is undone when it fails. Without one what it wrote stays, and the
	 * events of what it wrote with it.
	 */
	readonly guarded: <Result>(
		run: () => Promise<Result>,
		held: () => readonly unknown[],
	) => Promise<Result>;
	/** Why no list can be undone in the transaction of the call: its provider has none inside another. */
	readonly tryRefusal: () => string | undefined;
	/** Runs a step in a span; `undefined` when the use case has none. */
	readonly trace:
		| (<Result>(
				name: string,
				attributes: TraceAttributes,
				run: () => Promise<Result>,
				ending: (result: Result) => StepEnding,
		  ) => Promise<Result>)
		| undefined;
}

const hosts = new WeakMap<object, StepHost>();

/** Gives `useCase`, which is about to run its steps, what they reach. @internal */
export function setStepHost(useCase: object, host: StepHost): void {
	hosts.set(useCase, host);
}

/** What `setStepHost` gave `useCase`. @internal */
export function stepHostOf(useCase: object): StepHost | undefined {
	return hosts.get(useCase);
}
