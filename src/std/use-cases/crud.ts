import { fieldOf } from "../../core/blueprint/callable";
import { clearableOf } from "../../core/blueprint/clearable";
import { listOf } from "../../core/blueprint/list";
import { localizedInfoOf } from "../../core/blueprint/localized-info";
import {
	localizedChangeOf,
	mergeLocalized,
} from "../../core/blueprint/localized-update";
import { optionalOf } from "../../core/blueprint/optional";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../../core/blueprint/types/blueprint.interface";
import {
	generatesIds,
	isVersionedEntityClass,
} from "../../core/entity/abstract-entity";
import { isProperty } from "../../core/property/is-property";
import { derivePropertyOf } from "../../core/property/refine";
import type { AnyPropertyConstructor } from "../../core/property/types/property-collection.type";
import { derivedFrom, derivedSourcesOf } from "../../core/record/derived-keys";
import { isScalarProperty } from "../../core/record/json-blueprint";
import { ownInputOf, withSecretKeys } from "../../core/record/mask";
import { hasPlugin } from "../../core/record/plugin";
import type { Condition } from "../../core/repository/conditions";
import { ShowsCurrent } from "../../core/repository/current";
import { RepositoryUniqueViolation } from "../../core/repository/exceptions";
import { planQuery } from "../../core/repository/plan";
import { entityClassesOf } from "../../core/repository/references";
import { inspectRepository } from "../../core/repository/state";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseCompilation,
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type {
	AnyExceptionClass,
	UseCaseDependency,
} from "../../core/use-case/use-case";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import { Integer } from "../properties/primitives";
import { builtFrom } from "./derived";
import { heldChecks, ownerReferenceOf } from "./held";
import { listFiltersOf, matchedOf } from "./list-filter";
import { listSearchOf } from "./list-search";
import {
	asOf,
	capitalize,
	checkOptions,
	contextOf,
	distinct,
	entityUseCase,
	errorOf,
	fields,
	HOOKS,
	hooksOf,
	idOf,
	joinDependencies,
	keysOf,
	literal,
	loadSteps,
	metaOf,
	type Options,
	OWNER_KEY,
	type Owner,
	ownerOf,
	type Step,
	valuesOf,
	versionOf,
} from "./shared";
import type {
	CreateMaker,
	DeleteMaker,
	GetMaker,
	ListMaker,
	RestoreMaker,
	UpdateMaker,
} from "./types";
import { noVerifiedInInput } from "./verified";

/** What a use case makes itself of the entity it creates, by `checks`: no input gives it. */
interface Made {
	/** The keys of the entity it gives, each a reference. */
	readonly values: Readonly<Record<string, unknown>>;
	/** What the input takes in their place. */
	readonly input: Readonly<Record<string, BlueprintField>>;
	readonly response: Readonly<Record<string, BlueprintField>>;
	readonly returned: Readonly<Record<string, unknown>>;
	/** The steps that run once the entity is stored, as `$item`. */
	readonly after: readonly Step[];
}

/**
 * The declaration of `create` and of `register`, which adds `checks` and
 * their errors: an input of the keys of the entity, the entity built from
 * it and stored. The option `before` runs first, and the steps after it read
 * the input it gives; `checks` read it under `$input` all the same, rooted
 * by the function given. `taken` gets the keys of the entity the caller
 * chooses, before the compilation is made: those the input gives, and those
 * the entity derives from them.
 */
export function createCompilation(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
	checks: (input: string) => readonly Step[] = () => [],
	errors: readonly AnyExceptionClass[] = [],
	taken?: (keys: readonly string[]) => void,
	extraOptions: readonly string[] = [],
	made: Made = { values: {}, input: {}, response: {}, returned: {}, after: [] },
): UseCaseCompilation {
	if (
		hasPlugin(target.entity, "apiKey") &&
		!Object.hasOwn(made.values, "digest")
	) {
		target.unavailable(
			"its entity is an API key, whose digest and scopes no input may give: use apiKeyCreate",
		);
	}
	checkOptions(target, options, [
		...extraOptions,
		"as",
		"owner",
		"omit",
		"values",
		"relations",
		...(verb === "Create" ? ["computed"] : []),
		...HOOKS,
	]);
	const owner = ownerOf(target, options, { self: false });
	const shared = sharedOf(target, options);
	const omitted = keysOf(target, options, "omit");
	const computed = keysOf(target, options, "computed");
	const constants = valuesOf(target, options, "values");
	if (owner && Object.hasOwn(constants, owner.plan.key)) {
		target.unavailable(
			`"${owner.plan.key}" is the owner key, which the option owner fills from the context; leave it out of values`,
		);
	}
	const path = String(
		(options.route as { readonly path?: unknown } | undefined)?.path ?? "",
	);
	/**
	 * Whether the input may leave out the key of `plan` because the entity
	 * derives it. An entity a key holds is loaded by its id, so it is taken.
	 */
	const derivedKeys = derivedSourcesOf(target.entity);
	const derives = (plan: UseCaseFieldPlan): boolean =>
		derivedKeys.has(plan.key) &&
		plan.kind !== "entity" &&
		plan.kind !== "entity-list";
	const defaults: Readonly<Record<string, unknown>> = Object.fromEntries(
		target.fields
			.filter(
				(plan) =>
					inputDefaultOf(plan) !== undefined &&
					!derives(plan) &&
					!omitted.includes(plan) &&
					!computed.includes(plan) &&
					!Object.hasOwn(constants, plan.key) &&
					plan.key !== owner?.plan.key &&
					plan.key !== target.scope?.key &&
					// A parameter of the path of the route is always given.
					!path.includes(`{${plan.key}}`),
			)
			.map((plan) => [plan.key, inputDefaultOf(plan)]),
	);
	// Filled first, so that `before` and `after` see what the entity gets.
	const fills = Object.keys(defaults).length > 0;
	const hooks = hooksOf(target, options, fills ? "$filled" : "$input");
	const notFound = errorOf(target, options, "notFound", UseCaseEntityNotFound);
	const ownerError = errorOf(target, options, "owner", notFound);

	if (computed.length > 0) {
		if (options.before === undefined) {
			target.unavailable(
				"the option computed needs a before, which gives the keys back",
			);
		}
		for (const plan of computed) {
			const { key } = plan;
			if (new Set(computed).size !== computed.length) {
				target.unavailable(`computed names "${key}" twice`);
			}
			if (plan.identity) {
				target.unavailable(`computed "${key}" is an identity key`);
			}
			if (plan.kind === "entity" || plan.kind === "entity-list") {
				target.unavailable(
					`computed "${key}" holds an entity, which before cannot give back; it is loaded from an id of the input`,
				);
			}
			if (plan.convert) {
				target.unavailable(
					`computed "${key}" is converted when it is taken from the input, which before's result is not`,
				);
			}
			if (omitted.includes(plan) || Object.hasOwn(constants, key)) {
				target.unavailable(
					`computed "${key}" is also in omit or values, which already say where it comes from`,
				);
			}
			if (owner?.plan.key === key) {
				target.unavailable(`computed "${key}" is the owner key`);
			}
		}
	}

	const input: Record<string, BlueprintField> = { ...made.input };
	const values: Record<string, unknown> = {};
	const dependencies: Record<string, UseCaseDependency> = {
		repository: target.repository,
	};
	const steps: Step[] = [];
	const inputKeys: string[] = [];
	const used = new Set<AnyExceptionClass>([...errors, ...hooks.throws]);
	// The exception of a repeated unique key, when the options name one.
	const conflict =
		verb === "Create"
			? errorOf(target, options, "conflict", RepositoryUniqueViolation)
			: RepositoryUniqueViolation;
	const caught =
		conflict === RepositoryUniqueViolation
			? {}
			: { catch: { RepositoryUniqueViolation: conflict } };
	if (conflict !== RepositoryUniqueViolation) used.add(conflict);
	const take = (key: string, field: BlueprintField): void => {
		if (Object.hasOwn(input, key)) {
			target.unavailable(`two keys of the entity take the input "${key}"`);
		}
		input[key] = field;
	};
	/**
	 * Loads the entity a key holds, by the id of `reference`, and gives its
	 * name; with `checked`, one that has the owner key must be the caller's.
	 */
	const load = (
		key: string,
		reference: string,
		error: AnyExceptionClass,
		checked = false,
	): string => {
		const dependency = `${key}Repository`;
		const repository = target.relation(key, ["findById"]);
		dependencies[dependency] = repository;
		used.add(error);
		steps.push(
			{
				find: `${dependency}.findById`,
				args: [reference],
				as: `${key}Found`,
			},
			{ ensure: "exists", value: `$${key}Found`, error },
		);
		const held =
			checked && owner && !shared.has(key)
				? ownerReferenceOf(repository, owner)
				: "";
		if (held && owner) {
			steps.push({
				ensure: "equals",
				value: `$${key}Found.${held}`,
				other: `$context.${owner.context}`,
				error,
			});
		}
		return `$${key}Found`;
	};

	for (const plan of target.fields) {
		const { key } = plan;
		if (Object.hasOwn(made.values, key)) {
			values[key] = made.values[key];
			continue;
		}
		// The tenant is that of the call, whatever the input says.
		if (key === target.scope?.key) {
			if (
				Object.hasOwn(constants, key) ||
				omitted.includes(plan) ||
				computed.includes(plan)
			) {
				target.unavailable(
					`"${key}" is the key of the scope of the repository, which the context gives; leave it out of omit, values and computed`,
				);
			}
			values[key] = `$context.${target.scope.context}`;
			continue;
		}
		// A natural key (an id the entity does not make) comes with the input.
		if (plan.identity && (key !== "id" || generatesIds(target.entity))) {
			continue;
		}
		if (Object.hasOwn(constants, key)) {
			values[key] = literal(constants[key]);
			continue;
		}
		if (computed.includes(plan)) {
			values[key] = `${hooks.input}.${key}`;
			continue;
		}
		if (owner?.plan.key === key) {
			values[key] =
				plan.kind === "entity"
					? load(key, `$context.${owner.context}`, ownerError)
					: `$context.${owner.context}`;
			continue;
		}
		// An entity that may be absent, and a list of entities, cannot be
		// loaded by steps: they are left out, and given by `values` or later.
		const unloadable =
			plan.kind === "entity-list" || (plan.kind === "entity" && plan.optional);
		if (omitted.includes(plan) || unloadable) {
			if (!plan.optional && !derives(plan)) {
				target.unavailable(
					unloadable
						? `"${key}" holds a list of entities, which the input cannot take; give it in values`
						: `"${key}" is required and cannot be omitted`,
				);
			}
			continue;
		}
		take(
			plan.input.key,
			Object.hasOwn(defaults, key) ||
				(derives(plan) && !path.includes(`{${key}}`))
				? optionalOf(plan.input.field)
				: plan.input.field,
		);
		inputKeys.push(key);
		const given = `${hooks.input}.${plan.input.key}`;
		if (plan.kind === "entity") {
			values[key] = load(key, given, notFound, true);
		} else if (plan.convert) {
			steps.push({
				run: `convert${capitalize(key)}`,
				fn: plan.convert,
				args: [given],
				as: `${key}Converted`,
			});
			values[key] = `$${key}Converted`;
		} else {
			values[key] = given;
		}
	}
	const meta = metaOf(target, options, verb);
	// What the use case sets stays as it is, though it may be absent.
	const fixed = Object.keys(values).filter((key) => !inputKeys.includes(key));
	const chosen = [
		...inputKeys,
		...derivedFrom(target.entity, inputKeys, fixed),
	];
	noVerifiedInInput(target, "input", chosen, meta.name);
	if (
		chosen.includes("emailVerifiedAt") &&
		hasPlugin(target.entity, "verifiable")
	) {
		target.unavailable(
			'"emailVerifiedAt" says that the email is proven, which no input does: leave it out with omit: ["emailVerifiedAt"]',
		);
	}
	taken?.(chosen);
	const checkHeld = heldChecks(target, owner, shared, notFound).after(
		"$built",
		chosen,
	);
	if (checkHeld.length > 0) used.add(notFound);

	return {
		...meta,
		blueprint: fields(() => input),
		// What an entity made by another use case answers besides it is a secret.
		response: withSecretKeys(
			fields(() => ({
				[asOf(target, options)]: target.entity,
				...made.response,
			})),
			Object.keys(made.response),
		),
		...contextOf(owner),
		dependencies: joinDependencies(target, dependencies, hooks),
		errors: distinct(...used),
		steps: [
			...(fills
				? [
						{
							run: "fillDefaults",
							fn: (given: Readonly<Record<string, unknown>>) =>
								filledWith(defaults, given),
							args: ["$input"],
							as: "filled",
						},
					]
				: []),
			...hooks.before(),
			...checks(hooks.input),
			...steps,
			// A derived key the entity refuses is told as the input it comes from.
			derivedKeys.size > 0
				? {
						run: "buildEntity",
						fn: (given: Readonly<Record<string, unknown>>) =>
							builtFrom(target, given, meta.name, fixed),
						args: [values],
						as: "built",
					}
				: { build: target.entity, values, as: "built" },
			...checkHeld,
			{ create: "repository", value: "$built", as: "item", ...caught },
			...made.after,
			...hooks.after("$item"),
			{ return: { [asOf(target, options)]: "$item", ...made.returned } },
		],
	};
}

/**
 * The `default` the enum of a key declares, which the entity gets when the
 * input leaves the key out; the `default` of any other property is only its
 * demo value.
 */
function inputDefaultOf(plan: UseCaseFieldPlan): unknown {
	const field = plan.input.field as {
		readonly type?: { readonly inputDefault?: unknown };
	};
	return plan.kind === "property" ? field.type?.inputDefault : undefined;
}

/** `given`, with the value of `defaults` for each key it leaves out. */
function filledWith(
	defaults: Readonly<Record<string, unknown>>,
	given: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const filled = { ...given };
	for (const [key, value] of Object.entries(defaults)) {
		if (filled[key] === undefined) filled[key] = value;
	}
	return filled;
}

/**
 * The keys of the option `relations: { <key>: { shared: true } }`: the
 * entities the input loads that need not be the caller's.
 */
function sharedOf(
	target: UseCaseTargetInfo,
	options: Options,
): ReadonlySet<string> {
	const { relations } = options;
	if (relations === undefined) return new Set();
	if (!isPlain(relations)) {
		return target.unavailable(
			"the option relations must be an object of { shared } by key",
		);
	}
	const shared = new Set<string>();
	for (const [key, relation] of Object.entries(relations)) {
		const { kind, field } = target.field(key);
		if (
			kind === "entity-list" ||
			entityClassesOf({ [key]: field }).size === 0
		) {
			target.unavailable(
				`relations.${key} must name a key that holds an entity`,
			);
		}
		if (
			!isPlain(relation) ||
			Object.keys(relation).some((option) => option !== "shared") ||
			(relation.shared !== undefined && typeof relation.shared !== "boolean")
		) {
			target.unavailable(`relations.${key} must be { shared?: boolean }`);
		}
		if ((relation as { readonly shared?: boolean }).shared) shared.add(key);
	}
	return shared;
}

/** Builds an entity from the input and stores it. */
export const create = useCasePluginOf<"create", CreateMaker>("create", {
	description:
		"Builds an entity from the input (its keys, less the identity; an entity it holds by id) and stores it.",
	requires: { actions: ["create"] },
	compile: (target, options) => {
		return createCompilation(target, options, "Create");
	},
});

/** Gives the entity of an id. */
export const get = useCasePluginOf<"get", GetMaker>("get", {
	description: "Gives the entity of an id.",
	requires: { actions: ["findById"] },
	compile: (target, options) =>
		entityUseCase(target, options, "Get", [], () => ({
			steps: [],
			result: "$item",
		})),
});

/** The largest `limit` of `list`, unless its option `maxLimit` says otherwise. */
const MAX_LIMIT = 100;

/**
 * The declared index that serves the page of `list`: its `where` keys are
 * all matched by equality (the owner key and those of the option `where`),
 * and its `orderBy` is the first order. `undefined` when none does.
 */
function indexOf(
	target: UseCaseTargetInfo,
	owner: Owner | undefined,
	filters: readonly UseCaseFieldPlan[],
	orderBy: unknown,
): string | undefined {
	const indexes = inspectRepository(target.repository)?.indexes;
	if (indexes === undefined || Object.keys(indexes).length === 0) {
		return undefined;
	}
	const all = new Map<string, Condition>();
	for (const key of [
		target.scope?.key,
		owner?.plan.key,
		...filters.map((plan) => plan.key),
	]) {
		if (key !== undefined) all.set(key, { kind: "equal", value: true });
	}
	if (all.size === 0) return undefined;
	const first = (orderBy as readonly { readonly key: string }[])[0]?.key;
	const plan = planQuery(
		{ unique: [], indexes },
		{
			where: { all },
			...(first === undefined ? {} : { orderBy: [{ key: first }] }),
		},
	);
	return plan.access === "index" ? plan.index : undefined;
}

/**
 * The keys of the option `where`, each one the input matches by equality,
 * checked: that of the listings and of `report`. `check` refuses what only
 * its caller does.
 */
export function matchedKeys(
	target: UseCaseTargetInfo,
	options: Options,
	owner: Owner | undefined,
	check?: (plan: UseCaseFieldPlan) => void,
) {
	const filters = keysOf(target, options, "where");
	const filtered = new Set<string>();
	for (const plan of filters) {
		if (filtered.has(plan.key)) {
			target.unavailable(`where names "${plan.key}" twice`);
		}
		filtered.add(plan.key);
		if (
			plan.kind !== "property" ||
			plan.sensitive ||
			!isScalarProperty(plan.field as AnyPropertyConstructor)
		) {
			target.unavailable(
				`where "${plan.key}" must be a key that holds a scalar value, which the input can match by equality`,
			);
		}
		if (plan.optional) {
			target.unavailable(
				`where "${plan.key}" must be a required key of the entity, as the input requires it`,
			);
		}
		if (owner?.plan.key === plan.key) {
			target.unavailable(
				`where "${plan.key}" is the owner key, which owner already matches`,
			);
		}
		if (target.scope?.key === plan.key) {
			target.unavailable(
				`where "${plan.key}" is the key of the scope of the repository, which every read already matches`,
			);
		}
		check?.(plan);
	}
	return { filters, filtered };
}

/**
 * What a listing matches, by the options `owner`, `where`, `filter`,
 * `search` and `orderBy`, checked: that of `list` and of `export`, so that an
 * export gives no row its listing would not.
 */
export function listingOf(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
) {
	const owner = ownerOf(target, options);
	const { filters, filtered } = matchedKeys(target, options, owner, (plan) => {
		if (plan.key === "limit" || plan.key === "offset") {
			target.unavailable(
				`where "${plan.key}" would take the input of the page`,
			);
		}
	});
	const meta = metaOf(target, options, verb);
	const optional = listFiltersOf(
		target,
		options,
		owner,
		filtered,
		String(meta.name),
	);
	const search = listSearchOf(
		target,
		options,
		owner,
		filtered,
		Object.keys(optional?.input ?? {}),
		String(meta.name),
	);
	const chosen = optional !== undefined || search !== undefined;
	const { orderBy = [{ key: "createdAt", direction: "desc" }] } = options;
	if (!Array.isArray(orderBy)) {
		target.unavailable("the option orderBy must be a list of orders");
	}
	for (const order of orderBy as readonly { readonly key?: unknown }[]) {
		const { key, sensitive } = target.field(String(order?.key));
		if (sensitive) {
			target.unavailable(
				`orderBy "${key}" must be a key that is not sensitive, as the order tells its value`,
			);
		}
	}
	return { owner, filters, meta, optional, search, chosen, orderBy };
}

/** Gives a page of entities. */
export const list = useCasePluginOf<"list", ListMaker>("list", {
	description: "Gives a page of entities: { items, total, limit, offset }.",
	requires: {
		actions: ["findPage"],
		reads: { repository: [OWNER_KEY, { option: "orderBy.key" }] },
	},
	compile: (target, options) => {
		checkOptions(target, options, [
			"owner",
			"where",
			"filter",
			"search",
			"orderBy",
			"maxLimit",
		]);
		const { owner, filters, meta, optional, search, chosen, orderBy } =
			listingOf(target, options, "List");
		const { maxLimit = MAX_LIMIT } = options;
		if (!Number.isInteger(maxLimit) || (maxLimit as number) < 1) {
			target.unavailable("the option maxLimit must be a whole number above 0");
		}
		const Limit = Integer.with({ min: 0, max: maxLimit as number });
		// The largest offset a query takes.
		const Offset = Integer.with({ min: 0, max: Number.MAX_SAFE_INTEGER });
		const index = indexOf(target, owner, filters, orderBy);
		return {
			...meta,
			...(index === undefined ? {} : { index }),
			// The keys of `where` are the entity's, and none is sensitive.
			blueprint: ownInputOf(
				fields(() => ({
					...Object.fromEntries(
						filters.map((plan) => [plan.input.key, plan.input.field]),
					),
					...optional?.input,
					...search?.input,
					limit: optionalOf(Limit),
					offset: optionalOf(Offset),
				})),
			),
			response: fields(() => ({
				items: listOf(target.entity),
				total: Integer,
				limit: Integer,
				offset: Integer,
			})),
			...contextOf(owner),
			dependencies: { repository: target.repository },
			steps: [
				...(!chosen
					? []
					: [
							{
								run: "filterPage",
								// What the use case matches itself comes last: no filter replaces it.
								fn: (
									input: Readonly<Record<string, unknown>>,
									caller?: unknown,
								) => ({
									...optional?.whereOf(input),
									...search?.whereOf(input),
									...Object.fromEntries(
										filters.map((plan) => [
											plan.key,
											matchedOf(String(meta.name), input, plan.input.key),
										]),
									),
									...(owner ? { [owner.plan.key]: caller } : {}),
								}),
								args: [
									"$input",
									...(owner ? [`$context.${owner.context}`] : []),
								],
								as: "where",
							},
						]),
				{
					find: "repository.findPage",
					args: [
						{
							...(chosen
								? { where: "$where" }
								: owner || filters.length > 0
									? {
											where: {
												...(owner
													? { [owner.plan.key]: `$context.${owner.context}` }
													: {}),
												...Object.fromEntries(
													filters.map((plan) => [
														plan.key,
														`$input.${plan.input.key}`,
													]),
												),
											},
										}
									: {}),
							orderBy: literal(orderBy),
							limit: "$input.limit",
							offset: "$input.offset",
						},
					],
					as: "page",
				},
				{
					return: {
						items: "$page.items",
						total: "$page.total",
						limit: "$page.limit",
						offset: "$page.offset",
					},
				},
			],
		};
	},
});

/** The languages of the key of `plan`, when it is a localized field. */
function localizedOfPlan(plan: UseCaseFieldPlan) {
	return plan.kind === "blueprint"
		? localizedInfoOf(plan.input.field as AnyBlueprint)
		: undefined;
}

/**
 * `change` over `current`, and the issue of a value that would be left without
 * its default language: that of an absent key, started with another one.
 */
function localizedOver(
	current: unknown,
	change: unknown,
	main: string,
	[useCase, key]: readonly [string, string],
): unknown {
	const merged = mergeLocalized(current, change);
	if (merged && !Object.hasOwn(merged as object, main)) {
		invalidUseCaseValue(
			[
				{
					code: "required",
					message: "is required",
					path: [key, main],
					source: key,
				},
			],
			useCase,
			"input",
		);
	}
	return merged;
}

/** `convert`, for a key `null` clears: that is no value to convert. */
const clearing =
	(convert: (value: unknown) => unknown) =>
	(value: unknown): unknown =>
		value === null ? value : convert(value);

/**
 * The field of a key `clear: "empty"` clears: it reads `""` as `null`,
 * whatever the rules of the field.
 */
function blankAsNull(field: BlueprintField): BlueprintField {
	if (!isProperty(field)) return field;
	const optional = fieldOf(optionalOf(field)) as typeof field;
	const Blank = derivePropertyOf(optional, optional.type);
	Object.defineProperty(Blank, "safeParse", {
		value: (value: unknown) =>
			value === "" ? { value: null } : optional.safeParse(value),
		configurable: true,
		writable: true,
	});
	const narrowing = optional as unknown as {
		with(options: never): BlueprintField;
	};
	Object.defineProperty(Blank, "with", {
		value: (options: never) => blankAsNull(narrowing.with(options)),
		configurable: true,
		writable: true,
	});
	return Blank;
}

/** Changes the keys the input gives, of those the entity lets change. */
export const update = useCasePluginOf<"update", UpdateMaker>("update", {
	description:
		"Changes the change keys the input gives, leaving the others, and stores the entity.",
	requires: { actions: ["findById", "update"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"as",
			"owner",
			"omit",
			"relations",
			"clear",
			...HOOKS,
		]);
		const { clear = "null" } = options;
		if (clear !== "null" && clear !== "empty") {
			target.unavailable('clear must be "null" or "empty"');
		}
		const omitted = keysOf(target, options, "omit");
		const owner = ownerOf(target, options);
		const hooks = hooksOf(target, options);
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const held = heldChecks(target, owner, sharedOf(target, options), notFound);
		const changeable = target.changeKeys
			.map((key) => target.field(key))
			// An entity never moves to another tenant.
			.filter((plan) => plan.key !== target.scope?.key)
			// An entity is changed by a use case that loads it, written by hand.
			.filter((plan) => plan.kind !== "entity" && plan.kind !== "entity-list")
			.filter((plan) => !omitted.includes(plan));
		// A sensitive key (a password) is changed only with a proof, such as
		// the current password of `changePassword`, never from a plain input.
		const plans = changeable.filter((plan) => !plan.sensitive);
		if (plans.length === 0) {
			const sensitive = changeable.map((plan) => `"${plan.key}"`).join(", ");
			target.unavailable(
				changeable.length > 0
					? `the entity has no change key an input can take: ${sensitive} is sensitive, and the standard use cases never take a sensitive key as input (a password is changed by changePassword)`
					: "the entity has no change key an input can take",
			);
		}
		if (plans.some((plan) => plan.key === "id")) {
			target.unavailable('"id" cannot be a change key');
		}
		if (owner && plans.some((plan) => plan.key === owner.plan.key)) {
			target.unavailable(
				`"${owner.plan.key}" holds the owner, so with owner it cannot be a change key: the caller could give the entity away`,
			);
		}
		if (
			clear === "empty" &&
			!plans.some((plan) => plan.optional && isProperty(plan.input.field))
		) {
			target.unavailable(
				'clear "empty" needs an optional change key that holds a single value',
			);
		}
		const meta = metaOf(target, options, "Update");
		const steps: Step[] = [];
		for (const plan of plans) {
			const given = `${hooks.input}.${plan.input.key}`;
			let value = given;
			if (plan.convert) {
				steps.push({
					run: `convert${capitalize(plan.key)}`,
					fn: plan.optional ? clearing(plan.convert) : plan.convert,
					args: [given],
					as: `${plan.key}Converted`,
				});
				value = `$${plan.key}Converted`;
			}
			// Some languages of a localized key: over those the entity holds.
			const info = localizedOfPlan(plan);
			if (info) {
				const { key } = plan;
				steps.push({
					run: `merge${capitalize(key)}`,
					fn: (item: Readonly<Record<string, unknown>>, change: unknown) =>
						localizedOver(item[key], change, info.default, [
							String(meta.name),
							plan.input.key,
						]),
					args: ["$item", value],
					as: `${key}Merged`,
				});
				value = `$${key}Merged`;
			}
			steps.push({
				change: "$item",
				key: plan.key,
				value,
				ifPresent: true,
				// `null` clears an optional key; for a required one it is a value
				// like any other, which its property refuses.
				...(plan.optional ? { clear: "null" } : {}),
			});
		}
		const keys = plans.map((plan) => plan.key);
		steps.unshift(...held.before("$item", keys));
		steps.push(...held.after("$item", keys, "$heldBefore"));
		const version = versionOf(target);
		return {
			...meta,
			...version.settings,
			blueprint: fields(() => ({
				id: idOf(target),
				...Object.fromEntries(
					plans.map((plan) => {
						const info = localizedOfPlan(plan);
						const field = info
							? localizedChangeOf(plan.input.field as AnyBlueprint, info)
							: plan.input.field;
						return [
							plan.input.key,
							plan.optional
								? clearableOf(clear === "empty" ? blankAsNull(field) : field)
								: optionalOf(field),
						];
					}),
				),
				...version.input,
			})),
			response: fields(() => ({ [asOf(target, options)]: target.entity })),
			...contextOf(owner),
			dependencies: joinDependencies(
				target,
				{ repository: target.repository },
				hooks,
			),
			errors: distinct(notFound, ...hooks.throws),
			steps: [
				...loadSteps(owner, notFound),
				...hooks.before("$item"),
				// After `before`, which may refuse the call whatever its version,
				// and before the changes, so a conflict gives the entity as stored.
				...version.steps,
				...steps,
				{ update: "repository", value: "$item", as: "saved" },
				...hooks.after("$saved"),
				{ return: { [asOf(target, options)]: "$saved" } },
			],
		};
	},
});

/** Deletes the entity of an id, as the repository deletes: for good, or softly. */
const remove = useCasePluginOf<"delete", DeleteMaker>("delete", {
	description:
		"Deletes the entity of an id, hard or soft as the repository declares, and gives it.",
	requires: { actions: ["findById", "delete"] },
	compile: (target, { refused, ...options }) => {
		// A formula of the entity that removes it its own way says why here.
		if (typeof refused === "string") target.unavailable(refused);
		return entityUseCase(
			target,
			options,
			"Delete",
			[],
			() => ({
				steps: [
					// A versioned entity: the repository removes only the version
					// asked for, even when another write comes in between.
					isVersionedEntityClass(target.entity)
						? {
								run: "deleteVersion",
								fn: deleteVersion,
								args: ["$item", "$input.version"],
								as: "deleted",
							}
						: { delete: "repository", value: "$item", as: "deleted" },
				],
				result: "$deleted",
			}),
			true,
			true,
		);
	},
});

/** Deletes `entity` with the repository of the call, at `version` when one is given. */
function deleteVersion(
	entity: unknown,
	version: number | undefined,
	{
		dependencies,
	}: { readonly dependencies: Readonly<Record<string, unknown>> },
): unknown {
	const repository = dependencies.repository as {
		delete(entity: unknown, options?: { readonly version: number }): unknown;
	};
	return version === undefined
		? repository.delete(entity)
		: repository.delete(entity, { version });
}

export { remove as delete_ };

/** Restores the entity of `id` with the repository of the call, at `version` when one is given. */
function restoreVersion(
	id: unknown,
	version: number | undefined,
	{
		dependencies,
	}: { readonly dependencies: Readonly<Record<string, unknown>> },
): unknown {
	const repository = dependencies.repository as {
		restore(
			id: unknown,
			options?: { readonly version: number; readonly [ShowsCurrent]?: true },
		): unknown;
	};
	return version === undefined
		? repository.restore(id)
		: repository.restore(id, { version, [ShowsCurrent]: true });
}

/** Brings back a soft-deleted entity. */
export const restore = useCasePluginOf<"restore", RestoreMaker>("restore", {
	description:
		"Brings back the soft-deleted entity of an id; for a repository with soft deletion and the restore action.",
	requires: { actions: ["restore"], reads: { repository: [OWNER_KEY] } },
	compile: (target, options) => {
		checkOptions(target, options, ["as", "owner", ...HOOKS]);
		const owner = ownerOf(target, options);
		const hooks = hooksOf(target, options);
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const id = `${hooks.input}.id`;
		const checks: Step[] = [];
		if (owner?.plan.key === "id") {
			checks.push({
				ensure: "equals",
				value: id,
				other: `$context.${owner.context}`,
				error: notFound,
			});
		} else if (owner || target.scope) {
			// findById does not see a deleted entity: `exists` reads it with the
			// deleted ones, by its id and its owner, in the tenant of the call.
			if (!target.actions.includes("exists")) {
				target.unavailable(
					owner
						? 'with owner, it needs the action "exists", to read the deleted entity and its owner'
						: 'for a repository with a scope, it needs the action "exists", to read the deleted entity and its tenant',
				);
			}
			checks.push(
				{
					find: "repository.exists",
					args: [
						{
							where: {
								id,
								...(owner
									? { [owner.plan.key]: `$context.${owner.context}` }
									: {}),
							},
							withDeleted: true,
						},
					],
					as: "owned",
				},
				{ ensure: "true", value: "$owned", error: notFound },
			);
		}
		const meta = metaOf(target, options, "Restore");
		const version = versionOf(target);
		return {
			...meta,
			...version.settings,
			blueprint: fields(() => ({ id: idOf(target), ...version.input })),
			response: fields(() => ({ [asOf(target, options)]: target.entity })),
			...contextOf(owner),
			dependencies: joinDependencies(
				target,
				{ repository: target.repository },
				hooks,
			),
			errors: distinct(
				...(checks.length > 0 ? [notFound] : []),
				...hooks.throws,
			),
			steps: [
				...hooks.before(),
				...checks,
				// The repository reads the deleted entity, so it compares the version.
				version.settings.versioned
					? {
							run: "restoreVersion",
							fn: restoreVersion,
							args: [id, "$input.version"],
							as: "item",
						}
					: { restore: "repository", value: id, as: "item" },
				...hooks.after("$item"),
				{ return: { [asOf(target, options)]: "$item" } },
			],
		};
	},
});
