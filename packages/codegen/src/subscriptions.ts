import { optionalPluginKeys } from "./catalog";
import { checkSameProvider, declaresDelivery } from "./delivery";
import { eventEntriesOf, eventListsOf } from "./entity-events";
import { dateOfEvent, payloadFieldsOf } from "./event-payload";
import {
	cyclesOf,
	fieldsOfDecl,
	flagOf,
	parentRepositoriesOf,
	rootOf,
} from "./graph";
import { localizedFields } from "./languages";
import { type Field, parseFields } from "./model";
import { everyStepOf, isStepOf } from "./nested-steps";
import { isOptional, unhandedContextKeys } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { ResolvedSpec, SpecIssue, SubscriptionSpec } from "./spec/types";
import {
	followedKeysOf,
	isGeneric,
	isImported,
	PRIMITIVE_SCHEMAS,
	parseReference,
	sensitiveKeysOf,
	WRITE_ACTIONS,
	walkValue,
} from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

const KEYS = ["on", "run", "input", "context", "queue"];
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
];
/** The standard use cases whose steps only read. */
const READING_USE_CASES = ["get", "list", "report"];
/** The identity keys an entity may lack: only a change, or a delete, sets them. */
const LATE_IDENTITY = ["updatedAt", "deletedAt"];
/** The steps that cannot stop a use case by a rule of its own. */
const CERTAIN_STEPS = ["find", "build", "change", "create", "update", "return"];

/** A subscription in scope, with the parts of `on` and `run` that can be read. */
interface Subscription {
	readonly name: string;
	readonly spec: Json;
	/** Whether the spec declares it itself. */
	readonly own: boolean;
	readonly entity?: string;
	readonly event?: string;
	readonly command?: string;
	readonly operation?: string;
}

/** `text` cut at its first dot, or nothing when a part is missing. */
function partsOf(text: unknown): readonly [string?, string?] {
	if (typeof text !== "string") return [];
	const dot = text.indexOf(".");
	return dot < 1 || dot === text.length - 1
		? []
		: [text.slice(0, dot), text.slice(dot + 1)];
}

function read(name: string, spec: Json, own: boolean): Subscription {
	const [entity, event] = partsOf(spec.on);
	const [command, operation] = partsOf(spec.run);
	return { name, spec, own, entity, event, command, operation };
}

/** The `subscriptions` of the specs extended, at any depth, each once, as an application inherits them. */
function inheritedSubscriptions(scope: Scope): [string, Json][] {
	const found: [string, Json][] = [];
	const seen = new Set<ResolvedSpec>();
	const visit = (resolved: ResolvedSpec): void => {
		if (!isObject(resolved) || seen.has(resolved)) return;
		seen.add(resolved);
		for (const child of Object.values(resolved.extends ?? {})) visit(child);
		const declared: unknown = resolved.spec?.subscriptions;
		if (!isObject(declared)) return;
		for (const [name, spec] of Object.entries(declared)) {
			if (isObject(spec)) found.push([name, spec]);
		}
	};
	for (const resolved of scope.extended.values()) visit(resolved);
	return found;
}

/** What the subscriptions in scope run, as `"<Command>.<operation>"`. */
export function runBySubscriptions(scope: Scope, input: Json): Set<string> {
	const own = isObject(input.subscriptions)
		? Object.values(input.subscriptions).filter(isObject)
		: [];
	const inherited = inheritedSubscriptions(scope).map(([, spec]) => spec);
	return new Set(
		[...inherited, ...own]
			.map(({ run }) => run)
			.filter((run): run is string => typeof run === "string"),
	);
}

const declOf = (
	scope: Scope,
	name: unknown,
	kind: Decl["kind"],
): Decl | undefined => {
	const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
	return decl?.kind === kind ? decl : undefined;
};

const namesOfKind = (scope: Scope, kind: Decl["kind"]): string[] =>
	[...scope.decls.values()]
		.filter((decl) => decl.kind === kind)
		.map((decl) => decl.name);

const stepsOf = ({ spec }: Decl): readonly Json[] | undefined =>
	isObject(spec.implementation) && Array.isArray(spec.implementation.steps)
		? spec.implementation.steps.filter(isObject)
		: undefined;

const isOneOf =
	(kinds: readonly string[]) =>
	(step: Json): boolean =>
		kinds.some((kind) => isStepOf(step, kind));

const useCaseOf = (
	scope: Scope,
	{ command, operation }: Subscription,
): Decl | undefined => {
	const useCases = declOf(scope, command, "command")?.spec.useCases;
	return isObject(useCases) &&
		operation !== undefined &&
		Object.hasOwn(useCases, operation)
		? declOf(scope, useCases[operation], "useCase")
		: undefined;
};

// ---------------------------------------------------------------- what an event gives

/** A place a path may reach: its field, when known, and whether its values arrive masked. */
interface Place {
	readonly field: Field | undefined;
	readonly masked: boolean;
	/** Whether a value may have nothing there. */
	readonly absent: boolean;
	/** One item of a list, whose `field` is that of the list. */
	readonly item?: boolean;
}

type Fields = Readonly<Record<string, Field>>;

/** A place about which only that it exists is known. */
const UNKNOWN: Place = { field: undefined, masked: false, absent: false };

/** The places of `each`, absent too where one of them has none. */
function joined(each: readonly (readonly Place[])[]): readonly Place[] {
	const places = each.flat();
	return each.every(({ length }) => length > 0)
		? places
		: places.map((place) => ({ ...place, absent: true }));
}

/** The place of `segment` in an object of `fields`; `followed` are keys of no known field. */
function placeIn(
	fields: Fields,
	segment: string,
	scope: Scope,
	followed: readonly string[] = [],
	sensitive: ReadonlySet<string> = new Set(),
	late: readonly string[] = [],
): readonly Place[] {
	const field = Object.hasOwn(fields, segment) ? fields[segment] : undefined;
	if (field === undefined && !followed.includes(segment)) return [];
	return [
		{
			field,
			masked:
				sensitive.has(segment) ||
				(field !== undefined && flagOf(field, "sensitive", scope)),
			absent:
				field === undefined ? late.includes(segment) : isOptional(field, scope),
		},
	];
}

/** The place of `segment` in a value of the declaration `decl`. */
const placeInDecl = (decl: Decl, segment: string, scope: Scope) =>
	decl.kind === "record" || decl.kind === "entity"
		? placeIn(
				fieldsOfDecl(decl) ?? {},
				segment,
				scope,
				followedKeysOf(decl),
				sensitiveKeysOf(decl, scope),
				[
					...(decl.kind === "entity" ? LATE_IDENTITY : []),
					...(Array.isArray(decl.spec.plugins)
						? decl.spec.plugins.flatMap((name) =>
								optionalPluginKeys(String(name)),
							)
						: []),
				],
			)
		: placeIn(fieldsOfDecl(decl) ?? {}, segment, scope);

/** What `segment` of the value at `place` may hold, as the event gives it; none when it has no such key. */
function placesIn(
	{ field, item }: Place,
	segment: string,
	scope: Scope,
): readonly Place[] {
	// An identity key, or one of a plugin: what it holds is not known here.
	if (field === undefined) return [UNKNOWN];
	if (field.list !== undefined && item !== true) {
		// How many items a list has is only known when it arrives.
		return /^\d+$/.test(segment)
			? [{ field, masked: false, absent: true, item: true }]
			: [];
	}
	switch (field.kind) {
		case "inline":
			return placeIn(field.fields, segment, scope);
		case "localized":
			return scope.languages === undefined
				? []
				: placeIn(localizedFields(field.of, scope.languages), segment, scope);
		case "variant":
			// Which variant a value is, is only known when it arrives.
			return segment === field.key
				? [UNKNOWN]
				: joined(
						Object.values(field.variants).map((target) => {
							if ("fields" in target) {
								return placeIn(target.fields, segment, scope);
							}
							const decl = scope.decls.get(target.type);
							return decl === undefined
								? []
								: placeInDecl(decl, segment, scope);
						}),
					);
		case "money":
			return typeof field.currency !== "string" &&
				["amount", "currency"].includes(segment)
				? [UNKNOWN]
				: [];
		case "enum":
		case "file":
		case "sequence":
			return [];
		case "type": {
			const decl = scope.decls.get(field.type);
			if (decl !== undefined && decl.kind !== "property") {
				return placeInDecl(decl, segment, scope);
			}
			const root = rootOf(field.type, scope);
			return root?.kind === "enum" ||
				(root?.kind === "std" && PRIMITIVE_SCHEMAS.has(root.info.schemaType))
				? []
				: [UNKNOWN];
		}
	}
}

/** What `segment` of a value at one of `places` may hold. */
const follow = (places: readonly Place[], segment: string, scope: Scope) =>
	joined(
		places.map((place) =>
			placesIn(place, segment, scope).map((found) => ({
				...found,
				absent: found.absent || place.absent,
			})),
		),
	);

/** Whether a value of `field` holds, at any depth, something that arrives masked. */
function holdsMasked(
	field: Field | undefined,
	scope: Scope,
	seen = new Set<string>(),
): boolean {
	const inFields = (fields: Fields): boolean =>
		Object.values(fields).some(
			(inner) =>
				flagOf(inner, "sensitive", scope) || holdsMasked(inner, scope, seen),
		);
	const inType = (type: string): boolean => {
		const decl = scope.decls.get(type);
		if (decl === undefined || seen.has(type)) return false;
		seen.add(type);
		return (
			((decl.kind === "record" || decl.kind === "entity") &&
				sensitiveKeysOf(decl, scope).size > 0) ||
			inFields(fieldsOfDecl(decl) ?? {})
		);
	};
	switch (field?.kind) {
		case "inline":
			return inFields(field.fields);
		case "localized":
			return flagOf(field.of, "sensitive", scope);
		case "variant":
			return Object.values(field.variants).some((target) =>
				"fields" in target ? inFields(target.fields) : inType(target.type),
			);
		case "type":
			return inType(field.type);
		default:
			return false;
	}
}

/** What the event `name` of `entity` gives at `segment`: a key of the payload it declares, else of the entity. */
function placeInEvent(
	entity: Decl,
	name: string | undefined,
	segment: string,
	scope: Scope,
): readonly Place[] {
	const payload = payloadFieldsOf(entity, name, scope);
	return payload === undefined
		? placeInDecl(entity, segment, scope)
		: placeIn(payload, segment, scope);
}

// ---------------------------------------------------------------- one subscription

/** Checks the references of `value`, at `path`, against what the `event` of `entity` gives. */
function checkReferences(
	value: unknown,
	path: Path,
	entity: Decl | undefined,
	event: string | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	walkValue(
		value,
		(text) => {
			const [first, ...rest] = parseReference(text)?.path ?? [];
			if (parseReference(text)?.root !== "event" || first === undefined) {
				issues.push(
					issue(
						path,
						"invalid_reference",
						`"${text}" is not a value of the event: use "$event.<key>", or { "literal": "${text}" } for the text.`,
					),
				);
				return;
			}
			if (entity === undefined) return;
			let places = placeInEvent(entity, event, first, scope);
			let at = first;
			for (const segment of rest) {
				if (places.length === 0 || places.some(({ masked }) => masked)) break;
				places = follow(places, segment, scope);
				at = segment;
			}
			if (places.length === 0) {
				issues.push(
					issue(
						path,
						"unknown_key",
						`"${text}" names "${at}", which ${payloadFieldsOf(entity, event, scope) === undefined ? `the entity "${entity.name}"` : `the payload of "${entity.name}.${event}"`} does not have.`,
					),
				);
			} else if (
				places.some(({ masked, field }) => masked || holdsMasked(field, scope))
			) {
				issues.push(
					issue(
						path,
						"invalid_subscription",
						`"${text}" is sensitive, or holds a sensitive value, and an event carries it masked: read it in the operation, by the id of the entity.`,
					),
				);
			}
		},
		(code, text) =>
			issues.push(
				issue(
					path,
					code,
					code === "invalid_reference"
						? `"${text}" is not a valid reference: use "$event.<key>", or { "literal": "${text}" } for the text.`
						: `"${text}" is not a JSON value.`,
				),
			),
	);
}

/** The fields of the object `value` is, when `field` takes one whose keys are known. */
function fieldsFor(
	field: Field | undefined,
	value: Json,
	scope: Scope,
): Fields | undefined {
	const ofType = (type: string): Fields | undefined => {
		const decl = scope.decls.get(type);
		return decl === undefined || decl.kind === "property"
			? undefined
			: (fieldsOfDecl(decl) ?? undefined);
	};
	if (field?.kind === "inline") return field.fields;
	if (field?.kind === "type") return ofType(field.type);
	if (field?.kind !== "variant") return undefined;
	const name = value[field.key];
	if (typeof name !== "string" || !Object.hasOwn(field.variants, name)) {
		return undefined;
	}
	const target = field.variants[name] as NonNullable<
		(typeof field.variants)[string]
	>;
	return "fields" in target ? target.fields : ofType(target.type);
}

/** The first reference in `value` to something the event may lack, where `field` requires it. */
function lackingIn(
	value: unknown,
	field: Field | undefined,
	entity: Decl,
	event: string | undefined,
	scope: Scope,
	item = false,
): string | undefined {
	if (field === undefined) return undefined;
	if (typeof value === "string") {
		const reference = parseReference(value);
		const [first, ...rest] = reference?.path ?? [];
		if (reference?.root !== "event" || first === undefined) return undefined;
		if (!item && isOptional(field, scope)) return undefined;
		if (
			rest.length === 0 &&
			first === dateOfEvent(entity, event) &&
			payloadFieldsOf(entity, event, scope) === undefined
		) {
			return undefined;
		}
		const places = rest.reduce(
			(found, segment) => follow(found, segment, scope),
			placeInEvent(entity, event, first, scope),
		);
		return places.some(({ absent }) => absent) ? value : undefined;
	}
	if (Array.isArray(value)) {
		if (field.list === undefined || item) return undefined;
		for (const each of value) {
			const found = lackingIn(each, field, entity, event, scope, true);
			if (found !== undefined) return found;
		}
		return undefined;
	}
	if (
		!isObject(value) ||
		(Object.hasOwn(value, "literal") && Object.keys(value).length === 1) ||
		(field.list !== undefined && !item)
	) {
		return undefined;
	}
	const fields = fieldsFor(field, value, scope) ?? {};
	for (const [key, each] of Object.entries(value)) {
		if (!Object.hasOwn(fields, key)) continue;
		const found = lackingIn(each, fields[key], entity, event, scope);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** The fields of an `input` or `context` of a use case or a command, when they can be read. */
function fieldsOfRef(value: unknown, scope: Scope): Fields | undefined {
	if (typeof value === "string") {
		const decl = declOf(scope, value, "blueprint");
		return decl && fieldsOfDecl(decl);
	}
	return isObject(value)
		? (parseFields(value.fields, [], []) ?? undefined)
		: undefined;
}

/**
 * Checks `input` or `context`. `fields` are those the operation takes;
 * `undefined` when they are not known here, as for a standard use case, and
 * the application checks them when it is declared.
 */
function checkMapping(
	what: "input" | "context",
	{ name, spec, event }: Subscription,
	entity: Decl | undefined,
	fields: Fields | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const path = ["subscriptions", name, what];
	const mapping = spec[what] ?? {};
	if (!isObject(mapping)) {
		issues.push(
			issue(
				path,
				"invalid_subscription",
				`"${what}" is an object of values by key, e.g. { "id": "$event.id" }.`,
			),
		);
		return;
	}
	for (const [key, value] of Object.entries(mapping)) {
		checkReferences(value, [...path, key], entity, event, scope, issues);
		if (fields !== undefined && !Object.hasOwn(fields, key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a key of the ${what} of "${spec.run}".`,
					{ name: key, among: Object.keys(fields) },
				),
			);
			continue;
		}
		const lacking =
			entity === undefined
				? undefined
				: lackingIn(value, fields?.[key], entity, event, scope);
		if (lacking !== undefined) {
			issues.push(
				issue(
					[...path, key],
					"invalid_subscription",
					`"${spec.run}" requires this ${what}, and "${lacking}" is a value the event may not have: take a key it always has, read the value in the operation by the id of the entity, or make the key optional.`,
				),
			);
		}
	}
	const missing = Object.entries(fields ?? {})
		.filter(
			([key, field]) =>
				!Object.hasOwn(mapping, key) && !isOptional(field, scope),
		)
		.map(([key]) => `"${key}"`);
	if (missing.length > 0) {
		issues.push(
			issue(
				path,
				"invalid_subscription",
				`"${spec.run}" requires ${missing.join(", ")} in its ${what}${what === "context" ? ", and no user calls it" : ""}: give ${missing.length > 1 ? "each" : "it"} as "$event.<key>" or a value.`,
			),
		);
	}
}

/** Checks what one subscription of the spec says. */
function checkSubscription(
	subscription: Subscription,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { name, spec, entity, event, command, operation } = subscription;
	const path = ["subscriptions", name];
	const report = (
		at: Path,
		code: string,
		message: string,
		meant?: Parameters<typeof issue>[3],
	) => issues.push(issue([...path, ...at], code, message, meant));
	if (!isIdentifier(name)) {
		report([], "invalid_subscription", `"${name}" is not an identifier.`);
	}
	for (const key of Object.keys(spec)) {
		if (KEYS.includes(key)) continue;
		report(
			[key],
			"unknown_key",
			`"${key}" is not valid here. Valid keys: ${KEYS.join(", ")}.`,
			{ name: key, among: KEYS },
		);
	}
	if (
		spec.queue !== undefined &&
		(typeof spec.queue !== "string" || spec.queue === "")
	) {
		report(
			["queue"],
			"invalid_subscription",
			'"queue" is the name of a queue.',
		);
	}

	const raising = declOf(scope, entity, "entity");
	if (entity === undefined) {
		report(
			["on"],
			"invalid_subscription",
			'"on" is an event of an entity, "<Entity>.<event>".',
		);
	} else if (raising === undefined) {
		report(["on"], "unknown_entity", `"${entity}" is not a declared entity.`, {
			name: entity,
			among: namesOfKind(scope, "entity"),
		});
	} else if (!isImported(raising.spec)) {
		// A class written by hand may raise one it does not declare: a warning.
		const events = eventEntriesOf(raising.spec.events).map((one) => one.name);
		if (event !== undefined && !events.includes(event)) {
			report(
				["on"],
				"unknown_event",
				`"${entity}" declares no event "${event}"${events.length > 0 ? ` (${events.join(", ")})` : ""}: name it in the "events" of the entity.`,
				{ name: event, among: events },
			);
		}
	}

	const target = declOf(scope, command, "command");
	if (command === undefined) {
		report(
			["run"],
			"invalid_subscription",
			'"run" is an operation of a command, "<Command>.<operation>".',
		);
	} else if (target === undefined) {
		report(
			["run"],
			"unknown_command",
			`"${command}" is not a declared command.`,
			{
				name: command,
				among: namesOfKind(scope, "command"),
			},
		);
	} else if (isObject(target.spec.useCases)) {
		const operations = Object.keys(target.spec.useCases);
		if (operation !== undefined && !operations.includes(operation)) {
			report(
				["run"],
				"unknown_operation",
				`The command "${command}" has no operation "${operation}" (${operations.join(", ")}).`,
				{ name: operation, among: operations },
			);
		}
	}

	const useCase = useCaseOf(scope, subscription);
	const generic = useCase === undefined || isGeneric(useCase.spec);
	// The command checks its own context; without one, the use case does.
	const context = target?.spec.context ?? useCase?.spec.context;
	checkMapping(
		"input",
		subscription,
		raising,
		generic ? undefined : fieldsOfRef(useCase.spec.input, scope),
		scope,
		issues,
	);
	checkMapping(
		"context",
		subscription,
		raising,
		context === undefined
			? generic
				? undefined
				: {}
			: fieldsOfRef(context, scope),
		scope,
		issues,
	);
	// The command hands its use case only the keys both declare.
	const ofCommand =
		target?.spec.context === undefined
			? undefined
			: fieldsOfRef(target.spec.context, scope);
	const ofUseCase = generic
		? undefined
		: fieldsOfRef(useCase.spec.context, scope);
	const given = subscription.spec.context;
	if (ofCommand === undefined || ofUseCase === undefined) return;
	const unhanded = unhandedContextKeys(
		ofUseCase,
		ofCommand,
		isObject(given) ? given : {},
		scope,
	);
	if (unhanded.length > 0) {
		issues.push(
			issue(
				["subscriptions", subscription.name, "context"],
				"invalid_subscription",
				`"${subscription.spec.run}" requires ${unhanded.map((key) => `"${key}"`).join(", ")} in its context, which the command "${target?.name}" does not give it: declare ${unhanded.length > 1 ? "each" : "it"} as a required key of the context of the command.`,
			),
		);
	}
}

// ---------------------------------------------------------------- what raises an event

/**
 * The entities whose events a call of `command` may raise, as the core tells
 * them: those of the repositories it is given, of what a delete of them
 * cascades to, and those its steps build. A use case whose steps only read
 * raises none, and neither does a repository with no action that writes.
 */
function entitiesRaisedBy(command: Decl, scope: Scope): ReadonlySet<string> {
	const found = new Set<string>();
	const seen = new Set<string>();
	const repositories = [...scope.decls.values()].filter(
		(decl) => decl.kind === "repository",
	);
	const add = (repository: Decl): void => {
		if (seen.has(repository.name)) return;
		seen.add(repository.name);
		const { entity } = repository.spec;
		if (typeof entity === "string") found.add(entity);
		for (const child of repositories) {
			const { parents } = child.spec;
			if (
				parentRepositoriesOf(parents).includes(repository.name) &&
				Object.values(parents as Json).some(
					(parent) =>
						isObject(parent) &&
						parent.repository === repository.name &&
						parent.onDelete === "cascade",
				)
			) {
				add(child);
			}
		}
	};
	const visit = (name: unknown): void => {
		const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
		if (decl === undefined || seen.has(decl.name)) return;
		if (decl.kind === "repository") {
			const { actions } = decl.spec;
			if (
				!Array.isArray(actions) ||
				actions.some((action) => WRITE_ACTIONS.has(String(action)))
			) {
				add(decl);
			}
			return;
		}
		if (decl.kind !== "useCase") return;
		seen.add(decl.name);
		const { dependencies, repository, options } = decl.spec;
		const steps = stepsOf(decl);
		const every = everyStepOf(decl.spec.implementation).map(({ step }) => step);
		const reads =
			(steps !== undefined && every.every(isOneOf(READING_STEPS))) ||
			(isGeneric(decl.spec) &&
				READING_USE_CASES.includes(String(decl.spec.generic)));
		for (const step of every) {
			if (typeof step.build === "string") found.add(step.build);
		}
		const given = [
			repository,
			...(isObject(options)
				? [
						options.sessions,
						options.links,
						options.factors,
						options.identities,
						...(isObject(options.dependencies)
							? Object.values(options.dependencies)
							: []),
					]
				: []),
			...(isObject(dependencies) ? Object.values(dependencies) : []),
		];
		for (const dependency of given) {
			if (reads && declOf(scope, dependency, "repository")) continue;
			visit(dependency);
		}
	};
	const { useCases } = command.spec;
	for (const name of isObject(useCases) ? Object.values(useCases) : []) {
		visit(name);
	}
	return found;
}

/** The events, as `on` names them, that every call of `useCase` raises: only of one made of steps that all run (no `when`, no `cases`, no `each`) and no rule of which can stop it. */
function certainEventsOf(useCase: Decl, scope: Scope): ReadonlySet<string> {
	const found = new Set<string>();
	const steps = stepsOf(useCase);
	if (
		steps === undefined ||
		!steps.every(isOneOf(CERTAIN_STEPS)) ||
		steps.some((step) => step.when !== undefined)
	) {
		return found;
	}
	const { dependencies } = useCase.spec;
	const changed = new Set<unknown>();
	for (const step of steps) {
		if (Object.hasOwn(step, "change")) {
			// A change of several keys may find none of them.
			if (step.ifPresent !== true && step.keys === undefined) {
				changed.add(step.change);
			}
			continue;
		}
		const cycle = Object.hasOwn(step, "create")
			? "onCreate"
			: Object.hasOwn(step, "update") && changed.has(step.value)
				? "onUpdate"
				: undefined;
		if (cycle === undefined || !isObject(dependencies)) continue;
		const repository = dependencies[String(step.create ?? step.update)];
		const entity = declOf(
			scope,
			declOf(scope, repository, "repository")?.spec.entity,
			"entity",
		);
		for (const { name } of eventListsOf(entity?.spec.events)[cycle] ?? []) {
			found.add(`${entity?.name}.${name}`);
		}
	}
	return found;
}

/** Reports the commands that may raise an event `all` listens to and cannot store it. */
function checkCommands(
	input: Json,
	all: readonly Subscription[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	for (const command of scope.decls.values()) {
		if (command.kind !== "command") continue;
		const raised = entitiesRaisedBy(command, scope);
		const heard = all.find(({ entity, event }) => {
			const raising = declOf(scope, entity, "entity");
			return (
				raising !== undefined &&
				raised.has(raising.name) &&
				eventEntriesOf(raising.spec.events).some(({ name }) => name === event)
			);
		});
		if (heard === undefined) continue;
		if (command.spec.transaction !== true) {
			issues.push(
				issue(
					command.via === undefined
						? ["commands", command.name]
						: heard.own
							? ["subscriptions", heard.name, "on"]
							: ["extends"],
					"subscription_requires_transaction",
					`The command "${command.name}" may raise "${heard.spec.on}", which the subscription "${heard.name}" listens to and stores in the transaction of the call: set "transaction": true on the command. A use case that only reads can go to another command instead, with a repository that has no action that writes.`,
				),
			);
		} else if (command.via === undefined) {
			checkSameProvider(command, input, scope, issues);
		}
	}
}

/**
 * Checks the top-level `subscriptions`: that the event, the operation and the
 * keys of its input and context exist, that nothing sensitive is taken from
 * an event, that the commands that may raise it store it in a transaction,
 * and that no operations start one another without end.
 */
export function checkSubscriptions(
	input: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { subscriptions } = input;
	const all = new Map<string, Subscription>();
	const conflict = (name: string, path: Path): void => {
		issues.push(
			issue(
				path,
				"subscription_conflict",
				`Two subscriptions are named "${name}", here and in a spec it extends, or in two it extends. Deliveries are stored by that name: rename one.`,
			),
		);
	};
	for (const [name, spec] of inheritedSubscriptions(scope)) {
		const same = all.get(name);
		if (same !== undefined && same.spec !== spec) conflict(name, ["extends"]);
		all.set(name, read(name, spec, false));
	}
	if (subscriptions !== undefined) {
		if (!isObject(subscriptions)) {
			issues.push(
				issue(
					["subscriptions"],
					"invalid_subscription",
					'"subscriptions" is an object by name: { "confirmOnPaid": { "on": "Payment.paid", "run": "Bookings.confirm", "input": { "id": "$event.id" } } }.',
				),
			);
			return;
		}
		for (const [name, spec] of Object.entries(subscriptions)) {
			const path = ["subscriptions", name];
			if (!isObject(spec)) {
				issues.push(
					issue(
						path,
						"invalid_subscription",
						'A subscription is { "on", "run", "input"?, "context"?, "queue"? }.',
					),
				);
				continue;
			}
			if (all.has(name)) conflict(name, path);
			const subscription = read(name, spec, true);
			all.set(name, subscription);
			checkSubscription(subscription, scope, issues);
		}
		if (
			Object.keys(subscriptions).length > 0 &&
			!declaresDelivery(input, scope)
		) {
			issues.push(
				issue(
					["subscriptions"],
					"missing_delivery",
					'A subscription stores the events it listens to: declare where at the top level, "delivery": {} (the provider of the application) or "delivery": { "provider": "<key of providers>" }.',
				),
			);
		}
	}
	if (all.size === 0) return;
	checkCommands(input, [...all.values()], scope, issues);

	const [cycle] = cyclesOf(
		[...all.keys()],
		(name) => {
			const useCase = useCaseOf(scope, all.get(name) as Subscription);
			if (useCase === undefined) return [];
			const raised = certainEventsOf(useCase, scope);
			return [...all.values()]
				.filter(({ spec }) => raised.has(String(spec.on)))
				.map((other) => other.name);
		},
		true,
	);
	if (cycle !== undefined) {
		const own = cycle.find((name) => all.get(name)?.own);
		issues.push(
			issue(
				own === undefined ? ["extends"] : ["subscriptions", own],
				"subscription_cycle",
				`The subscriptions ${cycle.map((name) => `"${name}"`).join(" -> ")} start one another without end: each operation always raises the event of the next. Stop it with an "ensure" in one of them.`,
			),
		);
	}
}

/**
 * `subscription_event_undeclared`: an entity with a class written by hand may
 * raise an event it does not declare, and one that is misspelled never runs.
 */
export function undeclaredEventsOf(input: Json, scope: Scope): SpecIssue[] {
	if (!isObject(input.subscriptions)) return [];
	return Object.entries(input.subscriptions).flatMap(([name, spec]) => {
		if (!isObject(spec)) return [];
		const { entity, event } = read(name, spec, true);
		const raising = declOf(scope, entity, "entity");
		if (
			raising === undefined ||
			!isImported(raising.spec) ||
			eventEntriesOf(raising.spec.events).some((one) => one.name === event)
		) {
			return [];
		}
		return [
			{
				path: ["subscriptions", name, "on"],
				code: "subscription_event_undeclared",
				message: `"${entity}" declares no event "${event}". If its class raises it, name it in "emits" of its "events": until then it is stored after the commit, so a crash may lose it, and a misspelled one never runs "${spec.run}".`,
			},
		];
	});
}

/** `subscriptions` in its canonical form: by name, its keys in order, without empty mappings. */
export function canonicalSubscriptions(
	value: unknown,
): Record<string, SubscriptionSpec> | undefined {
	if (!isObject(value) || Object.keys(value).length === 0) return undefined;
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((name) => {
				const spec = isObject(value[name]) ? value[name] : {};
				return [
					name,
					Object.fromEntries(
						KEYS.filter((key) => {
							const given = spec[key];
							return (
								given !== undefined &&
								!(isObject(given) && Object.keys(given).length === 0) &&
								!(key === "queue" && given === "default")
							);
						}).map((key) => [key, structuredClone(spec[key])]),
					) as unknown as SubscriptionSpec,
				];
			}),
	);
}
