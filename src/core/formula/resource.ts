import type { AnyRepository } from "../repository/types/repository.interface";
import { sameOption } from "../use-case/job-pair";
import { useCaseOriginOf } from "../use-case/plugin";
import { isPlain } from "../use-case/steps/references";
import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { formulaPartsOf } from "./entity";
import { FormulaConflict, InvalidFormula } from "./exceptions";
import type { FormulaOrigin, FormulaReplaced } from "./types/formula.interface";

/**
 * What a call of `resourceOf` gave a command, over an entity with formulas:
 * the command checks that nothing replaced it, and `describe()` shows it.
 * @internal
 */
export interface ResourceBatch {
	readonly repository: AnyRepository;
	readonly path: string;
	readonly actions: readonly string[];
	readonly access?:
		| AccessDeclaration
		| Readonly<Record<string, AccessDeclaration | undefined>>;
	/** Every use case it gave, by operation. */
	readonly made: Readonly<Record<string, AnyUseCaseClass>>;
	/** The operation of the command each was given as. */
	readonly names: Readonly<Record<string, string>>;
	/** The use cases it gave that come from a formula, or that one added to, by operation. */
	readonly given: Readonly<
		Record<
			string,
			{
				readonly useCase: AnyUseCaseClass;
				readonly origins: readonly FormulaOrigin[];
				/** Whether it is a standard operation a formula added to. */
				readonly added: boolean;
				/** How the class that takes the place of the one of the formula is not as it. */
				readonly replaces?: FormulaReplaced;
			}
		>
	>;
}

const batches = new WeakSet<object>();

/** The formulas that added options to each class `resourceOf` made of a standard operation. */
const additions = new WeakMap<object, readonly FormulaOrigin[]>();

/** Those that added options to `UseCase`, or to the class an application made it from to give it a provider. */
function additionsOf(
	UseCase: AnyUseCaseClass,
): readonly FormulaOrigin[] | undefined {
	for (
		let current: unknown = UseCase;
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		const added = additions.get(current);
		if (added !== undefined) return added;
	}
	return undefined;
}

/** The first formula that added options to `UseCase`, a standard operation of a resource. @internal */
export const formulaAddingTo = (
	UseCase: AnyUseCaseClass,
): FormulaOrigin | undefined => additionsOf(UseCase)?.[0];

/**
 * Adds `batch` to `useCases` under a key of its own, which spreading them into
 * those of a command copies with them. @internal
 */
export function withResourceBatch<UseCases extends object>(
	useCases: UseCases,
	batch: ResourceBatch,
): UseCases {
	const kept = Object.freeze(batch);
	batches.add(kept);
	for (const each of Object.values(batch.given)) {
		// One in the place of a part was checked with what the formulas add to it.
		if (each.added || each.replaces) additions.set(each.useCase, each.origins);
	}
	return Object.assign(useCases, { [Symbol("resource")]: kept });
}

/** `useCases` without what `withResourceBatch` added, and that apart. @internal */
export function resourceBatchesIn(useCases: unknown): {
	readonly useCases: unknown;
	readonly batches: readonly ResourceBatch[];
} {
	const found: ResourceBatch[] = [];
	if (typeof useCases !== "object" || useCases === null) {
		return { useCases, batches: found };
	}
	const rest: Record<PropertyKey, unknown> = {};
	for (const key of Reflect.ownKeys(useCases)) {
		const value = (useCases as Record<PropertyKey, unknown>)[key];
		if (typeof key === "symbol" && batches.has(Object(value))) {
			found.push(value as ResourceBatch);
		} else rest[key] = value;
	}
	return found.length === 0
		? { useCases, batches: found }
		: { useCases: rest, batches: found };
}

/**
 * The operation of `useCases` that has the class `batch` made for
 * `operation`: the one it was given as, or another the command moved it to;
 * `undefined` when the command left it out. @internal
 */
export function servedAs(
	useCases: Readonly<Record<string, AnyUseCaseClass>>,
	{ made, names }: ResourceBatch,
	operation: string,
): string | undefined {
	const UseCase = made[operation];
	const name = names[operation] as string;
	return Object.hasOwn(useCases, name) && useCases[name] === UseCase
		? name
		: Object.keys(useCases).find((key) => useCases[key] === UseCase);
}

/**
 * Whether two values of an option say the same: data by what it holds, and a
 * function or a class only when it is the very one. The key of an owner is
 * `ownerId` when it says none.
 */
const sameMeaning = (option: string, one: unknown, other: unknown): boolean =>
	sameOption(withKey(option, one), withKey(option, other));

/** An owner with the key it has when it says none. */
const withKey = (option: string, value: unknown): unknown =>
	option === "owner" && isPlain(value)
		? { key: "ownerId", ...definedOf(value) }
		: value;

/** `value` without what is `undefined`, which says nothing. */
const definedOf = (value: Readonly<Record<string, unknown>>) =>
	Object.fromEntries(
		Object.entries(value).filter(([, item]) => item !== undefined),
	);

/** Whether no input of a use case with the options `given` has one of `keys`: left out, or set by the use case. */
const leavesOut = (
	keys: unknown,
	{ omit, values }: Readonly<Record<string, unknown>>,
): boolean =>
	[keys]
		.flat()
		.every(
			(key) =>
				(Array.isArray(omit) && omit.includes(key)) ||
				(isPlain(values) && Object.hasOwn(values, String(key))),
		);

/**
 * Whether the options `given` to a use case written by hand have every one a
 * formula adds to its operation, as `added` and by what it means, so that none is lost. The access
 * is its author's to say: the option `owner` holds whatever it is. @internal
 */
export function keepsFormulaOptions(
	added: Readonly<Record<string, unknown>>,
	given: unknown,
): boolean {
	return Object.entries(added).every(
		([option, value]) =>
			option === "access" ||
			(isPlain(given) &&
				(option === "omit"
					? leavesOut(value, given)
					: Object.hasOwn(given, option) &&
						sameMeaning(option, given[option], value))),
	);
}

/** The options the standard use cases of a file take from the formulas of their entity. @internal */
export const TRANSFER_TAKES: Readonly<
	Record<"import" | "export", readonly string[]>
> = {
	import: [
		"owner",
		"omit",
		"values",
		"relations",
		"computed",
		"before",
		"dependencies",
		"throws",
		"errors",
		"description",
		"tags",
		"deprecated",
		"idempotent",
	],
	export: [
		"owner",
		"where",
		"filter",
		"search",
		"orderBy",
		"errors",
		"description",
		"tags",
		"deprecated",
		"idempotent",
	],
};

/**
 * The options `given` to a standard use case, with those the formulas of its
 * entity add to `operation`, joined as `resourceOf` joins them: what each
 * leaves out of the input is left out, `values` are joined by key, and an
 * `access` given holds over that of a formula. `problem` says which option of
 * a formula is not among `takes`, or differs from the same one given
 * otherwise: none is left out in silence. @internal
 */
export function joinedFormulaOptions(
	parts: readonly {
		readonly kind: string;
		readonly name: string;
		readonly value: unknown;
		readonly origin: { readonly formula: string };
		readonly kept?: boolean;
	}[],
	operation: "create" | "update" | "list",
	given: Readonly<Record<string, unknown>>,
	takes: readonly string[],
): {
	readonly options: Readonly<Record<string, unknown>>;
	readonly problem?: string;
} {
	const options: Record<string, unknown> = { ...given };
	for (const { kind, name, value, origin, kept } of parts) {
		if (kind !== "operation" || name !== operation) continue;
		const refused = (reason: string) => ({
			options,
			problem: `the formula "${origin.formula}" ${reason}${kept ? "" : ` (or leave the options out of the entity with { use: "${origin.formula}", without: ["${operation}"] })`}`,
		});
		const differs = (option: string) =>
			refused(
				`adds "${option}" to ${operation}, and it is given otherwise: give it as the formula does, or not at all`,
			);
		for (const [option, added] of Object.entries(
			value as Readonly<Record<string, unknown>>,
		)) {
			if (added === undefined) continue;
			if (option === "access" && given.access !== undefined) continue;
			if (option !== "access" && !takes.includes(option)) {
				return refused(
					`adds "${option}" to ${operation}, which no use case of a file takes`,
				);
			}
			const held = options[option];
			if (option === "omit") {
				// What is not a list is refused by whoever reads the option.
				if (held === undefined || Array.isArray(held)) {
					options.omit = [
						...new Set([...((held ?? []) as unknown[]), ...[added].flat()]),
					];
				}
			} else if (option === "values" && isPlain(added)) {
				if (held !== undefined && !isPlain(held)) continue;
				const values: Record<string, unknown> = { ...(held as object) };
				for (const [key, constant] of Object.entries(added)) {
					if (
						Object.hasOwn(values, key) &&
						!sameOption(values[key], constant)
					) {
						return differs(`values.${key}`);
					}
					values[key] = constant;
				}
				options.values = values;
			} else if (held === undefined) {
				options[option] = added;
			} else if (!sameMeaning(option, held, added)) {
				return differs(option);
			}
		}
	}
	return { options };
}

/**
 * Refuses a standard operation written by hand over an entity whose formulas
 * add options to it: those options, such as the owner, would be lost. The
 * class `resourceOf` made has them, wherever it is passed. @internal
 */
export function checkFormulaOperations(
	source: string,
	useCases: Readonly<Record<string, AnyUseCaseClass>>,
): void {
	for (const UseCase of Object.values(useCases)) {
		if (additionsOf(UseCase) !== undefined) continue;
		const { plugin, repository, options, formula } =
			useCaseOriginOf(UseCase) ?? {};
		if (plugin === undefined || repository === undefined) continue;
		// One of a formula was made with them.
		if (formula !== undefined) continue;
		const part = formulaPartsOf(repository.entity, "operation").find(
			({ name, value }) =>
				name === plugin.name && !keepsFormulaOptions(value, options),
		);
		if (part === undefined) continue;
		throw new FormulaConflict({
			source,
			details: {
				formula: part.origin.formula,
				part: "options of the operation",
				name: part.name,
				// What the formula keeps cannot be left out.
				owner: `the command, written by hand (serve it with resourceOf${part.kept ? "" : `, or leave the options out of the entity with { use, without: ["${part.name}"] }`}),`,
				...whyOf(repository, part.name),
			},
		});
	}
}

/** The method and the path of a route, its parameters whatever their names. */
function routeKeyOf(UseCase: AnyUseCaseClass): string | undefined {
	const { route } = UseCase;
	return route?.path === undefined
		? undefined
		: `${route.method.toUpperCase()} ${route.path.replace(/\{[^}]*\}/g, "{}")}`;
}

/** Whether `UseCase`, written by hand, is the standard `operation` over `repository` with what the formulas add to it. */
function standsFor(
	UseCase: AnyUseCaseClass,
	repository: AnyRepository,
	operation: string,
): boolean {
	const origin = useCaseOriginOf(UseCase);
	return (
		origin?.plugin.name === operation &&
		origin.repository === repository &&
		formulaPartsOf(repository.entity, "operation").every(
			({ name, value }) =>
				name !== operation || keepsFormulaOptions(value, origin.options),
		)
	);
}

/** What the formulas of the entity say of a standard operation, such as what to serve instead. */
function whyOf(
	repository: AnyRepository,
	operation: string,
): { readonly why?: string } {
	const why = formulaPartsOf(repository.entity, "operation")
		.filter(({ name }) => name === operation)
		.map(({ value }) => (value as { description?: unknown }).description)
		.filter((text) => typeof text === "string")
		.map((text) => ` ${text}`)
		.join("");
	return why === "" ? {} : { why };
}

/** Who gives `UseCase`, for a message. */
function ownerOf(
	operation: string,
	UseCase: AnyUseCaseClass,
	all: readonly ResourceBatch[],
): string {
	for (const { made } of all) {
		if (Object.values(made).includes(UseCase)) {
			return `another resource (tell the two apart with names: { ${operation}: "..." } in one of them)`;
		}
	}
	return "the command";
}

/**
 * Refuses the `useCases` of the command `source` where one replaces, leaves
 * out or shares the route of what a formula gives through a resource: spreading
 * an object over another hides it otherwise. @internal
 */
export function checkResourceBatches(
	source: string,
	useCases: Readonly<Record<string, AnyUseCaseClass>>,
	all: readonly ResourceBatch[],
): void {
	const twice = all.find(({ repository }, index) =>
		all.slice(0, index).some((other) => other.repository === repository),
	);
	if (twice !== undefined) {
		throw new InvalidFormula({
			source,
			details: {
				reason: `"${twice.path}" is another resource of a repository whose entity has formulas: give a command one for each repository`,
			},
		});
	}
	for (const batch of all) {
		for (const [operation, { useCase, origins, added }] of Object.entries(
			batch.given,
		)) {
			const formula = origins[0]?.formula as string;
			const served = servedAs(useCases, batch, operation);
			const name = batch.names[operation] as string;
			const current = Object.hasOwn(useCases, name)
				? useCases[name]
				: undefined;
			if (served === undefined && current === undefined) {
				if (added) continue;
				throw new InvalidFormula({
					source,
					details: {
						reason: `the use case "${operation}" of the formula "${formula}" was taken out of what resourceOf gave: leave it out of the entity, with { use, without: ["${operation}"] }`,
					},
				});
			}
			if (served === undefined) {
				if (
					added &&
					standsFor(current as AnyUseCaseClass, batch.repository, operation)
				) {
					continue;
				}
				throw new FormulaConflict({
					source,
					details: {
						formula,
						part: added ? "options of the operation" : "use case",
						name: operation,
						owner: ownerOf(operation, current as AnyUseCaseClass, all),
					},
				});
			}
			if (added) continue;
			const route = routeKeyOf(useCase);
			if (route === undefined) continue;
			for (const [other, UseCase] of Object.entries(useCases)) {
				if (other === served || routeKeyOf(UseCase) !== route) continue;
				throw new FormulaConflict({
					source,
					details: {
						formula,
						part: "route",
						name: `${useCase.route?.method.toUpperCase()} ${useCase.route?.path}`,
						owner: `the operation "${other}"`,
						...whyOf(batch.repository, other),
					},
				});
			}
		}
	}
}

const resources = new WeakMap<object, readonly ResourceBatch[]>();

/** Keeps what the resources of `command` gave it. @internal */
export function setResourceBatches(
	command: object,
	all: readonly ResourceBatch[],
): void {
	if (all.length > 0) resources.set(command, all);
}

/** The resources of `command` over entities with formulas; none for any other. @internal */
export const resourceBatchesOf = (command: object): readonly ResourceBatch[] =>
	resources.get(command) ?? [];
