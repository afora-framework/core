import type { IBlueprintCollection } from "../blueprint/types/blueprint.interface";
import { type ILogger, resolveLogger, silentLogger } from "../logger/logger";
import { recordStateOf } from "../record/abstract-record";
import { noteChange } from "../record/changes";
import { isEntityClass } from "./entity";
import {
	type DeclaredPayload,
	declaredPayloadOf,
	type EventPayload,
	type EventPayloadOptions,
} from "./event-payload";

/** A class made by `entityOf`, including subclasses. */
export const EntityClassBrand = Symbol("entityClass");
/**
 * Any class made by {@link entityOf}, subclasses included: what {@link eventOf}
 * takes as the entity of an event.
 */
export type AnyEntityClass = (abstract new (
	value: never,
) => object) & { readonly [EntityClassBrand]: true };

const EventBrand = Symbol("event");

/** An immutable event declaration; only `eventOf` creates definitions. */
export interface EventDefinition {
	readonly name: string;
	readonly [EventBrand]: true;
}

/** What the handler of an event gets next to the entity. */
export interface EventHandlerContext {
	/**
	 * The logger of the application whose command raised the event; else the
	 * started application's; a logger that writes nothing without either.
	 */
	readonly logger: ILogger;
}

/** One queued occurrence, referencing the original entity rather than a snapshot. */
export interface EntityEvent<Entity = object> {
	readonly name: string;
	readonly entity: Entity;
	/**
	 * The payload the event declares, as it was when the event was emitted;
	 * absent for an event without one.
	 */
	readonly payload?: EventPayload;
	/** Runs the handler; `logger` replaces the one it would get. */
	handle(context?: Partial<EventHandlerContext>): Promise<void>;
}

/**
 * An event of the lifecycle of an entity, as `onCreate`, `onUpdate` and
 * `onDelete` take it: a definition made by {@link eventOf}, a list of them, or
 * a function that gives either, which lets the entity name an event declared
 * after its class.
 */
export type EntityEventReference =
	| EventDefinition
	| readonly EventDefinition[]
	| (() => EventDefinition | readonly EventDefinition[]);

/**
 * The lifecycle events of an entity, the options of {@link entityOf}:
 * `onCreate` is queued when a new entity is built, `onUpdate` after each
 * change, `onDelete` when it is destroyed, and `onRestore` when the
 * `restore` of its repository has written it back.
 */
export interface EntityEvents {
	readonly onCreate?: EntityEventReference;
	readonly onUpdate?: EntityEventReference;
	readonly onDelete?: EntityEventReference;
	/**
	 * Queued when the `restore` of a repository has written the row back;
	 * `onUpdate` is not. An entity that no repository soft-deletes never
	 * raises it.
	 *
	 * @experimental
	 */
	readonly onRestore?: EntityEventReference;
	/**
	 * The events the methods of the entity raise with `emit`, declared so
	 * `describe()` and the tools built on it know them. Declaring is optional:
	 * `emit` still accepts an event that is not listed.
	 */
	readonly emits?: EntityEventReference;
}

/** The cycles of the lifecycle an entity can name events for. */
export type EntityLifecycleCycle =
	| "onCreate"
	| "onUpdate"
	| "onDelete"
	| "onRestore";

const settingsOf = (entityClass: object): EntityEvents | undefined =>
	(entityClass as { readonly [EntityEventSettings]?: EntityEvents })[
		EntityEventSettings
	];

/** A reference resolved to its definitions. @internal */
export const definitionsOf = (
	reference: EntityEventReference,
): EventDefinition[] => {
	const events = typeof reference === "function" ? reference() : reference;
	return (Array.isArray(events) ? events : [events]) as EventDefinition[];
};

export const EntityEventSettings = Symbol("entityEvents");

const definitions = new WeakMap<
	EventDefinition,
	(entity: object) => EntityEvent<object>
>();
const queues = new WeakMap<object, EntityEvent<object>[]>();
/** How many events were queued, and the place of each among them. */
let queued = 0;
const places = new WeakMap<EntityEvent<object>, number>();
/** The payload of each definition declared with one. */
const payloads = new WeakMap<EventDefinition, DeclaredPayload>();
/** The values of the entity as each occurrence with a payload was emitted. */
const emitted = new WeakMap<
	EntityEvent<object>,
	Readonly<Record<string, unknown>>
>();
/** Whether a definition was given a handler. */
const withHandler = new WeakSet<EventDefinition>();
/** The occurrences whose definition was given a handler. */
const handled = new WeakSet<EntityEvent<object>>();

/**
 * Defines an event without executing its handler. Without a handler, the
 * event only carries the entity, for a policy such as `publishEvents`, and
 * `handle()` does nothing.
 *
 * Given `{ payload, from, handler }` in place of a handler, the event carries
 * a payload of its own, which policies and subscriptions give in place of the
 * entity: `from` takes it from the entity as the event is emitted, and
 * `payload`, a blueprint, validates it. One it rejects throws
 * {@link InvalidEventPayload} at `emit`.
 *
 * @throws {TypeError} when `entityClass` is not an entity class, `handler` is given and is not a function, or the payload cannot be taken from the entity.
 *
 * @example
 * ```ts
 * import { blueprintOf, type EventDefinition, entityOf, eventOf } from "@afora/core";
 *
 * class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {
 * 	publish(): void {
 * 		this.emit(PostPublished);
 * 	}
 * }
 *
 * // The annotation breaks TypeScript's circular inference through the base class.
 * const PostPublished: EventDefinition = eventOf(
 * 	"post.published",
 * 	Post,
 * 	async (post, { logger }) => logger.info("post.published", { id: post.id }),
 * );
 *
 * const post = new Post({ title: "Hi" });
 * post.publish();
 * for (const event of post.pullEvents()) await event.handle();
 *
 * // With a payload: what leaves the process is this, not the whole entity.
 * const PostRenamed: EventDefinition = eventOf("post.renamed", Post, {
 * 	payload: blueprintOf((ctx) => ({ id: ctx.id, name: ctx.string })),
 * 	from: (post) => ({ id: post.id, name: post.title }), // or { name: "title" }
 * });
 * ```
 */
export function eventOf<Class extends AnyEntityClass>(
	name: string,
	entityClass: Class,
	handler?: (
		entity: InstanceType<Class>,
		context: EventHandlerContext,
	) => Promise<void>,
): EventDefinition;
export function eventOf<
	Class extends AnyEntityClass,
	Properties extends IBlueprintCollection,
>(
	name: string,
	entityClass: Class,
	options: EventPayloadOptions<Class, Properties>,
): EventDefinition;
export function eventOf(
	name: string,
	entityClass: AnyEntityClass,
	given?: unknown,
): EventDefinition {
	if (!isEntityClass(entityClass)) {
		throw new TypeError("An event requires an entity class");
	}
	const options =
		typeof given === "object" && given !== null ? given : undefined;
	const handler = (
		options === undefined
			? given
			: (options as { readonly handler?: unknown }).handler
	) as
		| ((
				entity: object,
				context: EventHandlerContext & { readonly payload?: EventPayload },
		  ) => Promise<void>)
		| undefined;
	if (handler !== undefined && typeof handler !== "function") {
		throw new TypeError(`The handler of event ${name} must be a function`);
	}
	const declared =
		options === undefined
			? undefined
			: declaredPayloadOf(name, entityClass, options);
	const event: EventDefinition = Object.freeze({
		name,
		[EventBrand]: true as const,
	});
	if (handler) withHandler.add(event);
	if (declared) payloads.set(event, declared);
	definitions.set(event, (entity) => {
		if (!(entity instanceof entityClass)) {
			throw new TypeError(`Incompatible entity for event ${name}`);
		}
		const payload = declared?.of(entity);
		return Object.freeze({
			name,
			entity,
			...(payload === undefined ? {} : { payload }),
			async handle(context?: Partial<EventHandlerContext>): Promise<void> {
				if (!handler) return;
				await handler(entity, {
					logger:
						context?.logger ??
						resolveLogger(undefined, undefined) ??
						silentLogger,
					...(payload === undefined ? {} : { payload }),
				});
			},
		});
	});
	return event;
}

/** The payload `event` was declared with, if any. @internal */
export function payloadOfEvent(
	event: EventDefinition,
): DeclaredPayload | undefined {
	return payloads.get(event);
}

/** The values of the entity its payload was taken from, for an event with one. @internal */
export function emittedStateOf(
	event: EntityEvent,
): Readonly<Record<string, unknown>> | undefined {
	return emitted.get(event);
}

/** Whether `event` was given a handler by `eventOf`. @internal */
export function eventHasHandler(event: EventDefinition): boolean {
	return withHandler.has(event);
}

/** Whether `handle` of `event` runs a handler. @internal */
export function occurrenceHasHandler(event: EntityEvent): boolean {
	return handled.has(event);
}

/**
 * The lifecycle events of an entity class, by cycle, with their function
 * references resolved: what `describe()` gives. @internal
 */
export function lifecycleEventsOf(
	entityClass: object,
): Partial<Record<EntityLifecycleCycle, readonly EventDefinition[]>> {
	const settings = settingsOf(entityClass);
	const found: Partial<
		Record<EntityLifecycleCycle, readonly EventDefinition[]>
	> = {};
	for (const cycle of [
		"onCreate",
		"onUpdate",
		"onDelete",
		"onRestore",
	] as const) {
		const reference = settings?.[cycle];
		if (reference === undefined) continue;
		const list = definitionsOf(reference);
		if (list.length > 0) found[cycle] = list;
	}
	return found;
}

/**
 * The events an entity class declares its methods raise (`emits`), with the
 * function reference resolved: what `describe()` lists. @internal
 */
export function emittedEventsOf(
	entityClass: object,
): readonly EventDefinition[] {
	const reference = settingsOf(entityClass)?.emits;
	return reference === undefined ? [] : definitionsOf(reference);
}

/**
 * Queues `event` for `entity`; `first` puts it before those already queued.
 * What queues one for an entity already built calls `noteChange` first.
 */
export function enqueueEvent(
	entity: object,
	event: EventDefinition,
	first = false,
): void {
	enqueueAll(entity, [event], first);
}

/** Queues `events` in order: all of them, or none when the payload of one is invalid. */
function enqueueAll(
	entity: object,
	events: readonly EventDefinition[],
	first: boolean,
): void {
	const occurrences = events.map((event) => {
		const bind = definitions.get(event);
		if (!bind) throw new TypeError("Expected an eventOf definition");
		const occurrence = bind(entity);
		places.set(occurrence, ++queued);
		if (withHandler.has(event)) handled.add(occurrence);
		if (occurrence.payload !== undefined) {
			emitted.set(occurrence, recordStateOf(entity) ?? {});
		}
		return occurrence;
	});
	if (occurrences.length === 0) return;
	const queue = queues.get(entity) ?? [];
	if (first) queue.unshift(...occurrences);
	else queue.push(...occurrences);
	queues.set(entity, queue);
}

export function pullEntityEvents<Entity extends object>(
	entity: Entity,
): EntityEvent<Entity>[] {
	const queue = queues.get(entity);
	if (queue === undefined) return [];
	noteChange(entity);
	queues.delete(entity);
	return queue as EntityEvent<Entity>[];
}

/** A point in time among the events queued, for `returnEvents`. @internal */
export function eventMark(): number {
	return queued;
}

/**
 * Puts the `events` queued before `mark` back at the start of the queue of
 * their entity, in order, and forgets the others: what a failed attempt does
 * with the events it pulled. @internal
 */
export function returnEvents(
	events: readonly EntityEvent[],
	mark: number,
): void {
	for (const event of [...events].reverse()) {
		if ((places.get(event) ?? 0) > mark) continue;
		queues.set(event.entity, [event, ...(queues.get(event.entity) ?? [])]);
	}
}

/** The events queued for `entity`, which stay queued. @internal */
export function queuedEventsOf(entity: object): readonly EntityEvent[] {
	return [...(queues.get(entity) ?? [])];
}

/** Makes `events` those queued for `entity`, in place of any other. @internal */
export function putQueuedEvents(
	entity: object,
	events: readonly EntityEvent[],
): void {
	if (events.length === 0) queues.delete(entity);
	else queues.set(entity, [...events]);
}

/**
 * Moves the events queued for `from` to the end of the queue of `to`, so
 * that they are pulled with those of `to`: what a delete does with the
 * events of the children it cascades to. @internal
 */
export function moveEntityEvents(from: object, to: object): void {
	const moved = queues.get(from);
	if (moved === undefined || moved.length === 0) return;
	noteChange(from);
	noteChange(to);
	queues.delete(from);
	queues.set(to, [...(queues.get(to) ?? []), ...moved]);
}

/** Queues the `cycle` events of `entity`; `first` puts them before those already queued, in order. */
export function enqueueLifecycle(
	entity: object,
	cycle: EntityLifecycleCycle,
	first = false,
): void {
	const settings = (
		entity.constructor as unknown as {
			readonly [EntityEventSettings]: EntityEvents;
		}
	)[EntityEventSettings];
	const reference = settings?.[cycle];
	if (reference === undefined) return;
	enqueueAll(entity, definitionsOf(reference), first);
}
