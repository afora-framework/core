import type { ITraceSpan } from "../tracing/tracing";
import type { ExecutionScope } from "../use-case/scope";
import type { DeliveryWriter } from "./types/delivery.interface";
import type { DeliveryRepository } from "./types/engine.interface";
import { deliveryWriterOf } from "./write";

/** The repository of deliveries of the application that bound a command, by command. */
const boundRepositories = new WeakMap<object, DeliveryRepository>();

/**
 * Gives `command` the repository in which its event policy stores deliveries.
 * Before `verifyCommand`: its provider must be that of the transaction. @internal
 */
export function bindDeliveries(
	command: object,
	repository: DeliveryRepository,
): void {
	boundRepositories.set(command, repository);
}

/** The repository `bindDeliveries` gave `command`, if an application bound one. @internal */
export function boundDeliveries(
	command: object,
): DeliveryRepository | undefined {
	return boundRepositories.get(command);
}

/** What stores deliveries in `repository` through the transaction of `scope`. @internal */
export function deliveriesIn(
	repository: DeliveryRepository,
	scope: ExecutionScope | undefined,
	span?: ITraceSpan,
): DeliveryWriter {
	return deliveryWriterOf(repository, scope, span);
}
