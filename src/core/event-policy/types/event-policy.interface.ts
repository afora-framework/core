import type {
	CommandEventHandler,
	CommandEventInfo,
	CommandTransactionInfo,
} from "../../command/types/command.interface";
import type { EventPayload } from "../../entity/event-payload";
import type { JsonValue } from "../../json";
import type { Kind } from "../../symbols/kind";

/** The options of an event policy: JSON, so it can live in an `afora.json`. */
export type EventPolicyOptions = { readonly [key: string]: JsonValue };

/** What `eventPolicyOf` takes. */
export interface EventPolicySettings<
	Options extends object = EventPolicyOptions,
> {
	/** The name the policy is known by in a catalog and in `afora.json`. */
	readonly name: string;
	/** Why `options` cannot be used, or `undefined` when they can. */
	readonly validate?: (options: Options) => string | undefined;
	/** The handler a command awaits with the events of a call that succeeded. */
	readonly handle: (
		events: Parameters<CommandEventHandler>[0],
		info: CommandEventInfo,
		options: Options,
	) => void | Promise<void>;
	/**
	 * What the policy stores inside the transaction of the command, after the
	 * use case and before the commit: what it writes with `info.deliveries`
	 * commits or rolls back with the call, and a failure here rolls the call
	 * back. It runs for `run`, not for `execute`. The command then needs
	 * `transaction: true`, and the application a `delivery` whose repository
	 * has the provider of the others.
	 *
	 * @experimental
	 */
	readonly inTransaction?: (
		events: Parameters<CommandEventHandler>[0],
		info: CommandTransactionInfo,
		options: Options,
	) => void | Promise<void>;
	/** The keys of the application `publishers` the policy uses, so an application checks them when declared. */
	readonly publishers?: (options: Options) => readonly string[];
}

/**
 * Makes an event policy for the `events` setting of `commandOf`: a
 * `CommandEventHandler` that remembers its name and options.
 */
export type EventPolicyFactory<Options extends object = EventPolicyOptions> = (
	options?: Options,
) => CommandEventHandler;

/** How an event policy made by a factory is described: by name and options. */
export interface EventPolicyDescription {
	readonly kind: "policy";
	readonly name: string;
	readonly options: EventPolicyOptions;
}

/** Event policy factories by name: what resolves `{ "policy": name, "options": {...} }` of an `afora.json`. */
export interface IEventPolicyCatalog {
	readonly [Kind]: "event-policy-catalog";
	readonly policies: Readonly<Record<string, EventPolicyFactory<never>>>;
	/** Makes the policy `name` with `options`; throws `InvalidEventPolicy` for an unknown name or invalid options. */
	resolve(name: string, options?: EventPolicyOptions): CommandEventHandler;
}

/**
 * An event as a publisher receives it: JSON, with the entity masked by its
 * `toJSON`, or the payload the event declares.
 */
export interface PublishedEvent {
	/** The name given to `eventOf`. */
	readonly name: string;
	readonly command: string;
	readonly operation: string;
	/** The entity as JSON: sensitive values are masked. `null` for an event with a `payload`. */
	readonly entity: JsonValue;
	/**
	 * The payload the event declares (`eventOf(name, Entity, { payload })`),
	 * as it was when the event was emitted, its sensitive values masked. Absent
	 * for an event without one, and for one stored before it had one.
	 */
	readonly payload?: EventPayload;
}

/**
 * Where published events go: a WebSocket hub, a queue, a broker. Declared
 * under a key in `applicationOf({ publishers })`.
 */
export interface IEventPublisher {
	/**
	 * An event that comes from a stored delivery (see `outboxEvents`) may
	 * arrive more than once: it is given with a third argument, a
	 * `PublishedDelivery` whose `id` is the same each time. Declare
	 * `delivery?: PublishedDelivery` to read it.
	 */
	publish(topic: string, event: PublishedEvent): void | Promise<void>;
}

/** The stored delivery an event is published from. @experimental */
export interface PublishedDelivery {
	/** The same on every attempt: what a consumer deduplicates on. */
	readonly id: string;
	/** 1 on the first. */
	readonly attempt: number;
}

/** The payload of a stored delivery of kind `"publish"`: what its publisher is given. @internal */
export interface PublishPayload {
	readonly topic: string;
	readonly event: PublishedEvent;
}

/** The options of the `publishEvents` policy. */
export interface PublishEventsOptions {
	/** The key of the publisher in `applicationOf({ publishers })`. */
	readonly publisher: string;
	/**
	 * The topic of each event. `{event}`, `{command}`, `{operation}` and
	 * `{id}` (the id of the entity) are replaced: `"posts/{id}"`.
	 */
	readonly topic: string;
	/** The names of the events to publish; all of them by default. */
	readonly events?: readonly string[];
	/**
	 * Whether each event runs its own handler first, as `"after-commit"` does.
	 *
	 * @default true
	 */
	readonly handle?: boolean;
	/**
	 * What a failed publish does: `"log"` writes an error to the
	 * logger and goes on, since the call already committed; `"throw"` makes
	 * the call fail with `CommandEventFailed`.
	 *
	 * @default "log"
	 */
	readonly onPublishError?: "log" | "throw";
}

/** The options of the `outboxEvents` policy. @experimental */
export interface OutboxEventsOptions {
	/** The key of the publisher in `applicationOf({ publishers })`. */
	readonly publisher: string;
	/**
	 * The topic of each event. `{event}`, `{command}`, `{operation}` and
	 * `{id}` (the id of the entity) are replaced: `"posts/{id}"`.
	 */
	readonly topic: string;
	/** The names of the events to store; all of them by default. */
	readonly events?: readonly string[];
	/**
	 * Whether each event runs its own handler after the commit, as
	 * `"after-commit"` does.
	 *
	 * @default true
	 */
	readonly handle?: boolean;
	/**
	 * The queue the deliveries wait in.
	 *
	 * @default "events"
	 */
	readonly queue?: string;
}
