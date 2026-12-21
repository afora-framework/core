import type { EntityEvent } from "../entity/event";
import { providerOfRepository } from "../repository/state";
import type { ExecutionScope } from "../use-case/scope";
import { boundDeliveries } from "./bound";
import type { DeliveryDraft } from "./types/delivery.interface";

/** What the subscriptions of an application have to do with one of its commands. @internal */
export interface CommandSubscriptions {
	/**
	 * Whether the transaction of the command has to hold deliveries: it may
	 * raise an event they listen to, as far as the declarations tell, or its
	 * event policy or its jobs store some.
	 */
	readonly stores: boolean;
	/** Whether a subscription listens to `event`. */
	hears(event: EntityEvent): boolean;
	/** The deliveries of `events`, raised by a call of `operation`: one for each subscription to each. */
	draftsOf(
		events: readonly EntityEvent[],
		operation: string,
	): readonly DeliveryDraft[];
}

/** The subscriptions of the application that bound a command, by command. */
const boundSubscriptions = new WeakMap<object, CommandSubscriptions>();

/**
 * Gives `command` the subscriptions of its application. Before
 * `verifyCommand`, and after `bindDeliveries`. @internal
 */
export function bindSubscriptions(
	command: object,
	subscriptions: CommandSubscriptions,
): void {
	boundSubscriptions.set(command, subscriptions);
}

/** What `bindSubscriptions` gave `command`, if its application has subscriptions. @internal */
export function subscriptionsOfCommand(
	command: object,
): CommandSubscriptions | undefined {
	return boundSubscriptions.get(command);
}

/** Whether `scope` has a transaction that holds the deliveries of `command`. @internal */
export function holdsDeliveries(
	command: object,
	scope: ExecutionScope | undefined,
): boolean {
	const provider = providerOfRepository(boundDeliveries(command));
	return provider !== undefined && scope?.providers.has(provider) === true;
}
