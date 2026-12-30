import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import type { AnyCommand } from "../command/types/command.interface";
import { DEFAULT_ATTEMPTS } from "../delivery/backoff";
import { bindDeliveries, boundDeliveries } from "../delivery/bound";
import { DeliveryRejected } from "../delivery/exceptions";
import { eventFromStored, storedEventOf } from "../delivery/payload";
import { bindSubscriptions } from "../delivery/subscribed";
import type {
	DeliveryRepository,
	DeliveryTarget,
} from "../delivery/types/engine.interface";
import {
	type EntityEvent,
	emittedEventsOf,
	lifecycleEventsOf,
	payloadOfEvent,
} from "../entity/event";
import type { DeclaredPayload } from "../entity/event-payload";
import { collectedEntityOf } from "../entity/event-state";
import { publishedOf } from "../event-policy/published";
import type { PublishedEvent } from "../event-policy/types/event-policy.interface";
import { formulaOfDeclaration } from "../formula/application";
import { frozenJson, type JsonValue } from "../json";
import { type ILogger, writeLog } from "../logger/logger";
import { parseField } from "../parse/parse";
import { isMarked } from "../record/marks";
import { sensitiveKeysOf } from "../record/mask";
import { isRepository } from "../repository/repository";
import { findState, type RepositoryState } from "../repository/state";
import { isReport } from "../use-case/origin";
import { CallerSpanKey, CurrentDeliveryKey } from "../use-case/scope";
import { isStepOf } from "../use-case/steps/kind";
import { everyStep } from "../use-case/steps/nested";
import {
	followPath,
	isLiteralEscape,
	isPlain,
	parseReference,
	resolveValue,
	walkValue,
} from "../use-case/steps/references";
import { interpretedStepsOf } from "../use-case/steps/run";
import { isPrimitiveProperty } from "../use-case/steps/validate";
import { isOptionalField } from "../use-case/target";
import { type AnyUseCaseClass, isUseCaseClass } from "../use-case/use-case";
import {
	ApplicationConflict,
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
} from "./exceptions";
import type {
	SubscriptionDescription,
	SubscriptionSettings,
} from "./types/application.interface";

type Mapping = Readonly<Record<string, JsonValue>>;

/** A subscription of an application, checked against its declarations. */
interface Subscription {
	readonly name: string;
	readonly on: string;
	readonly entity: object;
	readonly event: string;
	/** Whether the entity says it raises the event, in a cycle or in `emits`. */
	readonly declared: boolean;
	/** The payload the entity declares the event with, if any. */
	readonly payload: DeclaredPayload | undefined;
	readonly run: string;
	readonly command: string;
	readonly operation: string;
	readonly input: Mapping;
	readonly context: Mapping | undefined;
	readonly queue: string;
}

/** The subscriptions of an application, its own and inherited ones. */
export interface ApplicationSubscriptions {
	readonly list: readonly Subscription[];
	readonly described: Readonly<Record<string, SubscriptionDescription>>;
	/** As they were written, for the applications that extend it. */
	readonly written: ReadonlyMap<string, Declared>;
}

/** A subscription as it was written, with the application that did. */
interface Declared {
	readonly from: string;
	/** Compared by identity: the same one may come by two extended applications. */
	readonly settings: SubscriptionSettings;
}

/** The subscriptions of each application, inherited or its own, for `extends`. */
const declaredSubscriptions = new WeakMap<
	object,
	ReadonlyMap<string, Declared>
>();

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const KEYS = ["on", "run", "input", "context", "queue"];
const DEFAULT_QUEUE = "default";
/** The steps that raise no event: a `call` is read in the use case it calls. */
const READING_STEPS = [
	"find",
	"ensure",
	"return",
	"call",
	"enqueue",
	"cases",
	"each",
	"try",
	// An entity with events has none of these.
	"patchMany",
	"incrementMany",
	"deleteMany",
];
/** The actions of a repository that write: one with none of them raises no event. */
const WRITING_ACTIONS = [
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
];
/** The steps that cannot stop a use case by a rule of its own. */
const CERTAIN_STEPS = ["find", "build", "change", "create", "update", "return"];

const isOneOf =
	(kinds: readonly string[]) =>
	(step: object): boolean =>
		kinds.some((kind) => isStepOf(step, kind));

/** `text` cut at its first dot, or `undefined` when a part is missing. */
function partsOf(text: unknown): readonly [string, string] | undefined {
	if (typeof text !== "string") return undefined;
	const dot = text.indexOf(".");
	return dot < 1 || dot === text.length - 1
		? undefined
		: [text.slice(0, dot), text.slice(dot + 1)];
}

/** Whether `entity` is the class `other`, or extends it: its events are then events of `other`. */
const isKindOf = (entity: object, other: object): boolean =>
	entity === other ||
	(typeof entity === "function" &&
		typeof other === "function" &&
		entity.prototype instanceof other);

/**
 * The optional date that every event `name` of `entity` has: `updatedAt` when
 * only a change or a restore raises it, and `deletedAt` when only a delete does.
 */
function dateOfEvent(entity: object, name: string): string | undefined {
	const cycles = lifecycleEventsOf(entity);
	const dates = (
		[
			[undefined, cycles.onCreate],
			["updatedAt", cycles.onUpdate],
			["deletedAt", cycles.onDelete],
			["updatedAt", cycles.onRestore],
			[undefined, emittedEventsOf(entity)],
		] as const
	).flatMap(([date, events]) =>
		events?.some((event) => event.name === name) ? [date] : [],
	);
	return new Set(dates).size === 1 ? dates[0] : undefined;
}

/** The events `entity` declares as `name`, in a cycle or in `emits`. */
const declaredEventsOf = (entity: object, name: string) =>
	[
		...Object.values(lifecycleEventsOf(entity)).flat(),
		...emittedEventsOf(entity),
	].filter((event) => event.name === name);

// ---------------------------------------------------------------- what an event gives

/**
 * What the event `name` of `entity` gives, whose fields `$event.<key>` names:
 * the payload it declares, else the entity that raised it. Two when it is
 * declared twice, once with a payload.
 */
function fieldsOfEvent(entity: object, name: string): readonly unknown[] {
	const each = declaredEventsOf(entity, name).map(
		(event) => payloadOfEvent(event)?.blueprint ?? entity,
	);
	return each.length === 0 ? [entity] : [...new Set(each)];
}

/**
 * What `$event` reads of a stored event: its payload; for one stored before
 * the event had a `payload`, the one its entity makes, or `undefined` when it
 * makes none; the entity of an event that declares none.
 */
const valuesOf = (
	{ entity, payload }: PublishedEvent,
	declared: DeclaredPayload | undefined,
): unknown =>
	payload ?? (declared === undefined ? entity : declared.ofStored(entity));

/** A place a path may reach, whether its values arrive masked, and whether one may have none. */
interface Place {
	readonly field: unknown;
	readonly masked: boolean;
	readonly absent: boolean;
}

/** The places of `each`, absent too where one of them has none. */
function joined(each: readonly (readonly Place[])[]): readonly Place[] {
	const places = each.flat();
	return each.every(({ length }) => length > 0)
		? places
		: places.map((place) => ({ ...place, absent: true }));
}

/** What the key `segment` of a value of `field` may hold, as `toJSON` gives it; none when it has no such key. */
function placesIn(field: unknown, segment: string): readonly Place[] {
	const record = isRecordClass(field) ? field : recordFieldOf(field)?.record;
	if (record !== undefined || isBlueprint(field)) {
		const blueprint = record?.blueprint ?? (field as AnyBlueprint);
		const { properties } = blueprint;
		if (!Object.hasOwn(properties, segment)) return [];
		const own = fieldOf(properties[segment] as BlueprintField);
		// The options of a record class hold those of its plugins too.
		const options = (
			record as { readonly options?: { readonly sensitive?: string[] } }
		)?.options;
		const sensitive = [
			...(options?.sensitive ?? []),
			...sensitiveKeysOf(blueprint),
		];
		return [
			{
				field: own,
				masked:
					sensitive.includes(segment) ||
					isMarked(own as BlueprintField, "sensitive"),
				absent: isOptionalField(own as BlueprintField),
			},
		];
	}
	if (isBlueprintList(field)) {
		return /^\d+$/.test(segment)
			? [
					{
						field: field.item,
						masked: isMarked(field.item, "sensitive", { lists: true }),
						// How many items a list has is only known when it arrives.
						absent: true,
					},
				]
			: [];
	}
	if (isBlueprintVariant(field)) {
		// Which variant a value is, is only known when it arrives.
		if (segment === field.key) {
			return [{ field: undefined, masked: false, absent: false }];
		}
		return joined(
			Object.values(field.variants as BlueprintVariants).map((variant) =>
				placesIn(variant, segment),
			),
		);
	}
	return isPrimitiveProperty(field)
		? []
		: [{ field, masked: false, absent: false }];
}

/** What `segment` of a value at one of `places` may hold. */
const follow = (places: readonly Place[], segment: string) =>
	joined(
		places.map((place) =>
			placesIn(place.field, segment).map((found) => ({
				...found,
				absent: found.absent || place.absent,
			})),
		),
	);

/** Where a path starts: the values of the event `name` of `entity`. */
const eventPlaces = (entity: object, name: string): readonly Place[] =>
	fieldsOfEvent(entity, name).map((field) => ({
		field,
		masked: false,
		absent: false,
	}));

/** The fields of the object `value` is, when `field` takes one whose keys are known. */
function propertiesFor(
	field: unknown,
	value: Readonly<Record<string, unknown>>,
): IBlueprintCollection | undefined {
	if (isBlueprint(field)) return field.properties;
	const record = recordFieldOf(field)?.record;
	if (record !== undefined) return record.blueprint.properties;
	if (!isBlueprintVariant(field)) return undefined;
	const variants = field.variants as BlueprintVariants;
	const name = value[field.key];
	return typeof name === "string" && Object.hasOwn(variants, name)
		? propertiesFor(variants[name], value)
		: undefined;
}

/** Whether a value of `field` holds, at any depth, something that arrives masked. */
function holdsMasked(field: unknown, seen = new Set<unknown>()): boolean {
	if (seen.has(field)) return false;
	seen.add(field);
	const record = isRecordClass(field) ? field : recordFieldOf(field)?.record;
	if (record !== undefined || isBlueprint(field)) {
		const { properties } = record?.blueprint ?? (field as AnyBlueprint);
		return Object.keys(properties).some((key) =>
			placesIn(field, key).some(
				(place) => place.masked || holdsMasked(place.field, seen),
			),
		);
	}
	if (isBlueprintList(field)) {
		return (
			isMarked(field.item, "sensitive", { lists: true }) ||
			holdsMasked(field.item, seen)
		);
	}
	if (isBlueprintVariant(field)) {
		return Object.values(field.variants as BlueprintVariants).some((variant) =>
			holdsMasked(variant, seen),
		);
	}
	return false;
}

// ---------------------------------------------------------------- declaration

/** The checks of one mapping, `input` or `context`, of a subscription. */
function mappingChecker(
	entity: object,
	on: string,
	fail: (reason: string) => never,
) {
	const name = partsOf(on)?.[1] ?? "";
	const start = eventPlaces(entity, name);
	const whole = start.some(({ field }) => field === entity);
	const holder = whole ? "entity" : "payload";
	// A payload says which of its keys it always has.
	const date = whole ? dateOfEvent(entity, name) : undefined;
	/** Checks the references of `value`; gives whether it has one. */
	const checkReferences = (value: JsonValue): boolean => {
		let found = false;
		walkValue(
			value,
			({ root, path }, text) => {
				found = true;
				if (root !== "event" || path.length === 0) {
					fail(`"${text}" is not a value of the event: use "$event.<key>".`);
				}
				let places = start;
				for (const segment of path) {
					places = follow(places, segment);
					if (places.length === 0) {
						fail(
							`"${text}" names "${segment}", which the ${holder} of "${on}" does not have.`,
						);
					}
					if (places.some(({ masked }) => masked)) {
						fail(
							`"${text}" is sensitive, so it would arrive masked: read it in the operation, by the id of the entity.`,
						);
					}
				}
				if (places.some(({ field }) => holdsMasked(field))) {
					fail(
						`"${text}" holds a sensitive value, which would arrive masked: read it in the operation, by the id of the entity.`,
					);
				}
			},
			(_issue, text) =>
				fail(
					`"${text}" is not a valid reference: use "$event.<key>", or { literal: "${text}" } for the text.`,
				),
		);
		return found;
	};
	/** Refuses a value the event may lack where `field`, at `name`, requires one: no delivery of such an event could run. */
	const checkPresence = (
		value: unknown,
		field: BlueprintField,
		name: string,
	): void => {
		if (typeof value === "string") {
			const { path } = parseReference(value) ?? {};
			if (
				path !== undefined &&
				!isOptionalField(field) &&
				!(path.length === 1 && path[0] === date) &&
				path.reduce(follow, start).some(({ absent }) => absent)
			) {
				fail(
					`${name} is required, and "${value}" is a value the event may not have: take a key it always has, read the value in the operation by the id of the entity, or make ${name} optional.`,
				);
			}
			return;
		}
		if (Array.isArray(value)) {
			if (!isBlueprintList(field)) return;
			const item = fieldOf(field.item as BlueprintField) as BlueprintField;
			for (const [index, each] of value.entries()) {
				checkPresence(each, item, `${name}.${index}`);
			}
			return;
		}
		if (!isPlain(value) || isLiteralEscape(value)) return;
		const properties = propertiesFor(field, value) ?? {};
		for (const [key, each] of Object.entries(value)) {
			if (!Object.hasOwn(properties, key)) continue;
			const inner = fieldOf(properties[key] as BlueprintField);
			checkPresence(each, inner as BlueprintField, `${name}.${key}`);
		}
	};
	const check = (
		what: "input" | "context",
		mapping: Mapping,
		properties: IBlueprintCollection,
		run: string,
		at: readonly string[] = [],
	): void => {
		const nameOf = (key: string) => `${what}.${[...at, key].join(".")}`;
		for (const [key, value] of Object.entries(mapping)) {
			if (!Object.hasOwn(properties, key)) {
				fail(`${nameOf(key)} is not a key of the ${what} of "${run}".`);
			}
			const field = fieldOf(
				properties[key] as BlueprintField,
			) as BlueprintField;
			if (!checkReferences(value)) {
				const given = resolveValue(value, () => undefined);
				if (parseField(field, given, [key], run).issues) {
					fail(`${nameOf(key)} is not a value "${run}" takes.`);
				}
			} else {
				if (isBlueprint(field) && isPlain(value)) {
					check(what, value as Mapping, field.properties, run, [...at, key]);
				}
				if (at.length === 0) checkPresence(value, field, nameOf(key));
			}
		}
		for (const [key, field] of Object.entries(properties)) {
			if (
				Object.hasOwn(mapping, key) ||
				isOptionalField(fieldOf(field) as BlueprintField)
			) {
				continue;
			}
			fail(
				`"${run}" requires ${nameOf(key)}${what === "context" ? ", and no user calls it: give it" : ": give it"}, as "$event.<key>" or a value.`,
			);
		}
	};
	return check;
}

/** The names registered in an application, as the checks read them. */
type Registered = ReadonlyMap<string, { readonly value: unknown }>;

/** Checks one subscription against what the application registers. */
function subscriptionOf(
	source: string,
	name: string,
	settings: SubscriptionSettings,
	registry: { readonly entities: Registered; readonly commands: Registered },
): Subscription {
	const fail = (reason: string): never => {
		throw new InvalidApplicationDeclaration({
			source,
			details: { reason: `subscriptions.${name}: ${reason}` },
		});
	};
	const unregistered = (reference: string): never => {
		throw new UnregisteredApplicationReference({
			source,
			details: { holder: `subscription "${name}"`, reference },
		});
	};
	if (!IDENTIFIER.test(name)) fail("its name must be an identifier.");
	if (!isPlain(settings) || Array.isArray(settings)) {
		fail("expected { on, run, input?, context?, queue? }.");
	}
	const unknown = Object.keys(settings).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) {
		fail(`it has no "${unknown}": expected ${KEYS.join(", ")}.`);
	}
	const { on, run, queue } = settings;
	const listens = partsOf(on) ?? fail('expected on to be "<Entity>.<event>".');
	const runs =
		partsOf(run) ?? fail('expected run to be "<Command>.<operation>".');
	if (queue !== undefined && (typeof queue !== "string" || queue === "")) {
		fail("expected queue to be the name of a queue.");
	}
	const [entityName, event] = listens;
	const [commandName, operation] = runs;
	const entity = (registry.entities.get(entityName)?.value ??
		unregistered(`entity "${entityName}"`)) as object;
	const command = (registry.commands.get(commandName)?.value ??
		unregistered(`command "${commandName}"`)) as AnyCommand;
	if (!Object.hasOwn(command.useCases, operation)) {
		fail(
			`the command "${commandName}" has no operation "${operation}": expected ${command.operations.join(", ")}.`,
		);
	}
	const UseCase = command.useCases[operation] as AnyUseCaseClass;
	const mappingOf = (key: "input" | "context"): Mapping | undefined => {
		const given = settings[key];
		if (given === undefined) return undefined;
		const copy = frozenJson(given, key, fail);
		return isPlain(copy) && !Array.isArray(copy)
			? (copy as Mapping)
			: fail(`expected ${key} to be an object of values by key.`);
	};
	const input = mappingOf("input") ?? {};
	const context = mappingOf("context");
	const check = mappingChecker(entity, on, fail);
	check("input", input, UseCase.blueprint.properties, run);
	// The command checks its own context; without one, the use case does.
	const expected = (command.context ?? UseCase.context) as
		| AnyBlueprint
		| undefined;
	check("context", context ?? {}, expected?.properties ?? {}, run);
	// The command hands its use case the keys both declare: what the use case
	// requires is given only through them.
	if (command.context !== undefined && UseCase.context !== undefined) {
		const handed = command.context.properties;
		for (const [key, field] of Object.entries(UseCase.context.properties)) {
			if (
				!Object.hasOwn(handed, key) &&
				!isOptionalField(fieldOf(field as BlueprintField) as BlueprintField)
			) {
				fail(
					`"${run}" requires context.${key}, which the command "${commandName}" does not declare, so no delivery could give it: declare it in the context of the command.`,
				);
			}
		}
		check(
			"context",
			Object.fromEntries(
				Object.entries(context ?? {}).filter(([key]) =>
					Object.hasOwn(UseCase.context?.properties ?? {}, key),
				),
			),
			UseCase.context.properties,
			run,
		);
	}
	const definitions = declaredEventsOf(entity, event);
	return {
		name,
		on,
		entity,
		event,
		declared: definitions.length > 0,
		payload: definitions.map(payloadOfEvent).find((each) => each),
		run,
		command: commandName,
		operation,
		input,
		context,
		queue: queue ?? DEFAULT_QUEUE,
	};
}

/**
 * The events, as `on` writes them without the entity, that every call of
 * `UseCase` raises, by entity: of one made of steps, with no step that could
 * stop it by a rule (`ensure`, `run`, `invoke`, `call`) or that runs only in
 * some calls (`when`, `cases`, `each`). None for any other.
 */
function certainEventsOf(
	UseCase: AnyUseCaseClass,
): readonly { readonly entity: object; readonly event: string }[] {
	const steps = interpretedStepsOf(UseCase);
	if (
		steps === undefined ||
		!steps.every(isOneOf(CERTAIN_STEPS)) ||
		steps.some((step) => step.when !== undefined)
	) {
		return [];
	}
	const changed = new Set<unknown>();
	return steps.flatMap((step) => {
		if (Object.hasOwn(step, "change")) {
			// A change of several keys may find none of them.
			if (step.ifPresent !== true && step.keys === undefined) {
				changed.add(step.change);
			}
			return [];
		}
		const cycle = Object.hasOwn(step, "create")
			? "onCreate"
			: Object.hasOwn(step, "update") && changed.has(step.value)
				? "onUpdate"
				: undefined;
		if (cycle === undefined) return [];
		const repository = UseCase.dependencies[String(step.create ?? step.update)];
		const entity = findState(repository)?.entity as object | undefined;
		return entity === undefined
			? []
			: (lifecycleEventsOf(entity)[cycle] ?? []).map(({ name }) => ({
					entity,
					event: name,
				}));
	});
}

/** The names of the subscriptions that start one another without end, as far as the steps tell. */
function cycleIn(
	list: readonly Subscription[],
	commands: Registered,
): readonly string[] | undefined {
	const next = new Map(
		list.map((subscription) => {
			const command = commands.get(subscription.command)?.value as AnyCommand;
			const raised = certainEventsOf(
				command.useCases[subscription.operation] as AnyUseCaseClass,
			);
			return [
				subscription,
				list.filter((other) =>
					raised.some(
						({ entity, event }) =>
							isKindOf(entity, other.entity) && event === other.event,
					),
				),
			] as const;
		}),
	);
	const done = new Set<Subscription>();
	const visit = (
		current: Subscription,
		path: readonly Subscription[],
	): readonly string[] | undefined => {
		const start = path.indexOf(current);
		if (start !== -1) return path.slice(start).map(({ name }) => name);
		if (done.has(current)) return undefined;
		for (const other of next.get(current) ?? []) {
			const found = visit(other, [...path, current]);
			if (found !== undefined) return found;
		}
		done.add(current);
		return undefined;
	};
	for (const subscription of list) {
		const found = visit(subscription, []);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * The subscriptions of an application, those of the applications it extends
 * and its own, each checked against what it registers; `undefined` without any.
 */
export function applicationSubscriptionsOf(
	source: string,
	declared: unknown,
	extended: readonly object[],
	registry: {
		readonly entities: Registered;
		readonly commands: Registered;
		readonly delivery: boolean;
	},
): ApplicationSubscriptions | undefined {
	const invalid = (reason: string): never => {
		throw new InvalidApplicationDeclaration({ source, details: { reason } });
	};
	const all = new Map<string, Declared>();
	const add = (name: string, entry: Declared): void => {
		const same = all.get(name);
		if (same !== undefined && same.settings !== entry.settings) {
			throw new ApplicationConflict({
				source,
				details: {
					reason: `The subscription "${name}" is declared by "${same.from}" and by "${entry.from}": its deliveries are stored by name, so rename one.`,
					origins: [same.from, entry.from],
					declarations: [`subscription ${name}`, `subscription ${name}`],
				},
			});
		}
		all.set(name, entry);
	};
	for (const application of extended) {
		for (const entry of declaredSubscriptions.get(application) ?? []) {
			add(...entry);
		}
	}
	if (declared !== undefined) {
		if (!isPlain(declared) || Array.isArray(declared)) {
			invalid(
				"Expected `subscriptions` to be an object of { on, run, input? } by name.",
			);
		}
		for (const [name, settings] of Object.entries(declared as object)) {
			add(name, { from: source, settings });
		}
	}
	if (all.size === 0) return undefined;
	if (!registry.delivery) {
		invalid(
			"The application has subscriptions, whose events are stored before they run: declare where with applicationOf({ delivery: { repository } }).",
		);
	}
	const list = [...all].map(([name, { settings }]) =>
		subscriptionOf(source, name, settings, registry),
	);
	const cycle = cycleIn(list, registry.commands);
	if (cycle !== undefined) {
		invalid(
			`The subscriptions ${[...cycle, cycle[0]].map((name) => `"${name}"`).join(" -> ")} start one another without end: each operation always raises the event of the next. Stop it with an \`ensure\` or a condition in one of them.`,
		);
	}
	return {
		list,
		described: Object.fromEntries(
			list.map(({ name, on, run, input, context }) => {
				const { from, settings } = all.get(name) as Declared;
				const origin = formulaOfDeclaration(settings);
				return [
					name,
					{
						from,
						on,
						run,
						...(settings.input === undefined ? {} : { input }),
						...(context === undefined ? {} : { context }),
						...(settings.queue === undefined ? {} : { queue: settings.queue }),
						...(origin === undefined ? {} : { origin }),
					},
				];
			}),
		),
		written: all,
	};
}

/** Keeps the `subscriptions` of `application` for those that extend it. */
export function setSubscriptions(
	application: object,
	subscriptions: ApplicationSubscriptions | undefined,
): void {
	if (subscriptions !== undefined) {
		declaredSubscriptions.set(application, subscriptions.written);
	}
}

// ---------------------------------------------------------------- storing

/**
 * The entities whose events a call of `command` may raise, as far as its
 * declarations tell: those of the repositories it is given, of what a delete
 * of them cascades to, and those its steps build. A use case whose steps only
 * read raises none, and neither does a repository with no action that writes.
 */
function entitiesRaisedBy(command: AnyCommand): ReadonlySet<object> {
	const found = new Set<object>();
	const seen = new Set<unknown>();
	const add = (state: RepositoryState | undefined): void => {
		if (state === undefined || seen.has(state)) return;
		seen.add(state);
		found.add(state.entity);
		for (const child of state.children ?? []) {
			if (child.onDelete === "cascade") add(findState(child.repository));
		}
	};
	const visit = (UseCase: AnyUseCaseClass): void => {
		if (seen.has(UseCase)) return;
		seen.add(UseCase);
		const steps = interpretedStepsOf(UseCase);
		const every = everyStep(steps ?? []).map(([, step]) => step);
		// The `run` of a report is given no repository: its steps say what it does.
		const allowed = isReport(UseCase)
			? [...READING_STEPS, "run"]
			: READING_STEPS;
		const reads = steps !== undefined && every.every(isOneOf(allowed));
		for (const step of every) {
			if (Object.hasOwn(step, "build")) found.add(step.build as object);
		}
		for (const dependency of Object.values(UseCase.dependencies)) {
			if (isUseCaseClass(dependency)) visit(dependency);
			else if (!reads && isRepository(dependency)) {
				const state = findState(dependency);
				if (state?.actions.some((name) => WRITING_ACTIONS.includes(name))) {
					add(state);
				}
			}
		}
	};
	for (const UseCase of Object.values(command.useCases)) {
		visit(UseCase as AnyUseCaseClass);
	}
	return found;
}

/**
 * Has `command` store what the subscriptions listen to among its events;
 * before `verifyCommand`. Refuses one that may raise such an event without a
 * transaction. `deliveries` is the repository of `delivery`, as bound.
 */
export function subscribeCommand(
	source: string,
	command: AnyCommand,
	subscriptions: ApplicationSubscriptions | undefined,
	deliveries: object | undefined,
): void {
	if (subscriptions === undefined || deliveries === undefined) return;
	const { list } = subscriptions;
	const raised = [...entitiesRaisedBy(command)];
	const heard = list.find(
		({ declared, entity }) =>
			declared && raised.some((one) => isKindOf(one, entity)),
	);
	if (heard !== undefined && !command.transaction) {
		throw new InvalidApplicationDeclaration({
			source,
			details: {
				reason: `The command "${command.commandName}" may raise "${heard.on}", which the subscription "${heard.name}" listens to: its delivery is stored in the transaction of the call, so the command needs transaction: true. A use case that only reads can go to another command instead, with a repository that has no action that writes.`,
			},
		});
	}
	const listeningTo = ({ name, entity }: EntityEvent) =>
		list.filter(
			(each) =>
				each.event === name && isKindOf(entity.constructor, each.entity),
		);
	// `bindOutbox` bound it already when its policy or its jobs store some.
	const stores = heard !== undefined || boundDeliveries(command) !== undefined;
	bindDeliveries(command, deliveries as DeliveryRepository);
	bindSubscriptions(command, {
		stores,
		hears: (event) => listeningTo(event).length > 0,
		draftsOf: (events, operation) =>
			events.flatMap((event: EntityEvent) => {
				const listening = listeningTo(event);
				if (listening.length === 0) return [];
				const published = publishedOf(
					event,
					"",
					{ command, operation },
					collectedEntityOf(event),
				);
				return listening.map(({ name, on, queue }) => ({
					kind: "subscription" as const,
					queue,
					target: name,
					payload: storedEventOf({ topic: on, event: published.event }),
					chain: `subscription:${name}`,
				}));
			}),
	});
}

/** Says on start which subscriptions listen to an event their entity does not declare: a misspelled one never runs. */
export function warnUndeclaredEvents(
	subscriptions: ApplicationSubscriptions | undefined,
	logger: ILogger | undefined,
): void {
	for (const { name, on, declared } of subscriptions?.list ?? []) {
		if (declared) continue;
		writeLog(logger, "warn", "subscription-event-undeclared", {
			subscription: name,
			on,
		});
	}
}

// ---------------------------------------------------------------- running

/** `queues` with those the subscriptions wait in, which need no settings. */
export function withSubscriptionQueues<Settings extends object>(
	subscriptions: ApplicationSubscriptions | undefined,
	queues: Readonly<Record<string, Settings>> | undefined,
): Readonly<Record<string, Settings | Record<never, never>>> {
	return {
		...Object.fromEntries(
			(subscriptions?.list ?? []).map(({ queue }) => [queue, {}]),
		),
		...queues,
	};
}

/** The keys `issues` are about, without the values: the log and the row keep them. */
const placesOf = (
	issues: readonly {
		readonly code: string;
		readonly path: readonly (string | number)[];
	}[],
): string =>
	issues.map(({ path, code }) => `${path.join(".")} (${code})`).join(", ");

/**
 * What handles the deliveries of each subscription: runs its operation, with
 * the input and the context its mapping takes from the stored event, and
 * tells it the delivery. What can never fit is `DeliveryRejected`.
 */
export function subscriptionTargets(
	subscriptions: ApplicationSubscriptions | undefined,
	commands: Readonly<Record<string, unknown>>,
): (target: string) => DeliveryTarget | undefined {
	const targets = new Map<string, DeliveryTarget>();
	for (const subscription of subscriptions?.list ?? []) {
		const { name, on, run, operation } = subscription;
		const command = commands[subscription.command] as AnyCommand & {
			run(operation: string, input: unknown, options: object): Promise<unknown>;
		};
		const UseCase = command.useCases[operation] as AnyUseCaseClass;
		const contextBlueprint = (command.context ?? UseCase.context) as
			| AnyBlueprint
			| undefined;
		const reject = (reason: string): never => {
			throw new DeliveryRejected({ source: name, details: { reason } });
		};
		targets.set(name, {
			...DEFAULT_ATTEMPTS,
			async handle({ id, attempt, payload }, span) {
				const stored =
					eventFromStored(payload) ?? reject("Expected a stored event.");
				if (stored.topic !== on) {
					reject(
						`It was stored for "${stored.topic}", and the subscription now listens to "${on}".`,
					);
				}
				const values = valuesOf(stored.event, subscription.payload);
				// Never read from the entity: a key there may mean something else.
				if (values === undefined) {
					reject(
						`"${on}" was stored before it had a payload, and its stored entity does not give what the payload needs.`,
					);
				}
				const resolved = (mapping: Mapping) =>
					resolveValue(mapping, ({ path }) => followPath(values, path));
				const input = resolved(subscription.input);
				const context = resolved(subscription.context ?? {});
				for (const [what, blueprint, value] of [
					["input", UseCase.blueprint as AnyBlueprint, input],
					["context", contextBlueprint, context],
				] as const) {
					const issues = blueprint?.safeParse(value).issues;
					if (issues) {
						reject(
							`The event does not fit the ${what} of "${run}": ${placesOf(issues)}.`,
						);
					}
				}
				await command.run(operation, input, {
					...(contextBlueprint === undefined ? {} : { context }),
					[CurrentDeliveryKey]: { id, attempt },
					[CallerSpanKey]: span,
				});
			},
		});
	}
	return (target) => targets.get(target);
}
