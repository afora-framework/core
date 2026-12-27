import type { CurrentDeliveryInfo } from "../../delivery/current";
import type { JobEnqueueOptions } from "../../delivery/job";
import type { DeliveryReceipt } from "../../delivery/types/delivery.interface";
import type { TraceAttributes } from "../../tracing/tracing";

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
	 * it collected.
	 */
	readonly attempt: <Result>(run: () => Promise<Result>) => Promise<Result>;
	/**
	 * Why a step cannot run again in the transaction of the call: a write came
	 * before, or its provider has no transaction inside another. `undefined`
	 * when it can, and without a transaction.
	 */
	readonly retryRefusal: () => string | undefined;
	/** Runs a step in a span; `undefined` when the use case has none. */
	readonly trace:
		| (<Result>(
				name: string,
				attributes: TraceAttributes,
				run: () => Promise<Result>,
				skipped: (result: Result) => boolean,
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
