import type { CurrentDeliveryInfo } from "../../delivery/current";
import type { JobEnqueueOptions } from "../../delivery/job";
import type { DeliveryReceipt } from "../../delivery/types/delivery.interface";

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
