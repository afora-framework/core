import { differencesOf, sameAccess } from "../application/checked";
import { isBlueprint } from "../blueprint/is-blueprint";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import { isProperty } from "../property/is-property";
import { isScalarProperty } from "../record/json-blueprint";
import {
	maskCollection,
	maskValueOf,
	secretKeysOf,
	sensitiveKeysOf,
} from "../record/mask";
import { sensitivePathOf } from "../record/sensitive";
import { findState } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import { accessChangesOf } from "../use-case/access-change";
import {
	isAsMade,
	type UseCaseAround,
	useCaseOriginOf,
} from "../use-case/plugin";
import { everyStep } from "../use-case/steps/nested";
import { isPlain } from "../use-case/steps/references";
import type { UseCaseCompilation } from "../use-case/types/plugin.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { isUseCaseLike, type ReadHook, resolvedUse } from "./around";
import { InvalidFormula } from "./exceptions";
import { hookCopyOf } from "./hook-copy";
import { losesScope, shownKeysOf } from "./replaced-wider";
import { keepsFormulaOptions } from "./resource";
import type {
	FormulaHookFunction,
	FormulaOrigin,
	FormulaPartAround,
	FormulaReplaced,
	FormulaReplacing,
} from "./types/formula.interface";

type Step = Readonly<Record<string, unknown>>;
type Refuse = (reason: string) => never;

/** The use case of a formula that `around` is said of. */
export interface AroundTarget {
	readonly origin: FormulaOrigin;
	readonly part: string;
	/** Who serves it, for the messages. */
	readonly source: string;
	/** What the resource has by name. */
	readonly useCases: Readonly<Record<string, unknown>>;
}

/** The names of the steps and of the dependencies that hold the hooks. */
const NAMES = { before: "formulaBefore", after: "formulaAfter" } as const;

const refuseWith =
	(source: string): Refuse =>
	(reason) => {
		throw new InvalidFormula({ source, details: { reason } });
	};

/** A frozen copy of `value` of `blueprint` with what is sensitive masked, but for the keys of `clear`. */
function shown(
	blueprint: AnyBlueprint | undefined,
	value: unknown,
	clear: readonly string[],
): unknown {
	if (blueprint === undefined || !isPlain(value)) return undefined;
	const masked = maskCollection(
		blueprint.properties,
		value,
		[...sensitiveKeysOf(blueprint), ...secretKeysOf(blueprint)],
		true,
	);
	const { properties } = blueprint as {
		readonly properties: IBlueprintCollection;
	};
	return Object.freeze(
		Object.fromEntries(
			Object.entries(masked).map(([key, item]) => [
				key,
				clear.includes(key)
					? hookCopyOf(value[key], properties[key])
					: hookCopyOf(item),
			]),
		),
	);
}

/** Where a hook that is a use case takes a key from. */
interface KeySource {
	readonly reference: unknown;
	/** The first sensitive value it holds, by its path. */
	readonly sensitive?: string;
}

const keysOf = (
	blueprint: AnyBlueprint,
	referenceOf: (key: string) => unknown,
): ReadonlyMap<string, KeySource> =>
	new Map(
		Object.keys(blueprint.properties).map((key) => {
			const sensitive = sensitivePathOf(blueprint, [key]);
			return [
				key,
				{
					reference: referenceOf(key),
					...(sensitive === undefined ? {} : { sensitive }),
				},
			];
		}),
	);

/** What the use case answers, key by key, and what the one record in it holds. */
function answeredKeys(
	response: UseCaseCompilation["response"],
	result: unknown,
): ReadonlyMap<string, KeySource> {
	if (!isBlueprint(response)) return new Map();
	const at = (value: unknown, key: string): unknown =>
		typeof value === "string" && value.startsWith("$")
			? `${value}.${key}`
			: isPlain(value)
				? value[key]
				: undefined;
	const own = keysOf(response, (key) => at(result, key));
	const records = Object.entries(
		response.properties as IBlueprintCollection,
	).flatMap(([key, field]) => {
		const record = recordFieldOf(field);
		return record === undefined || record.optional ? [] : [{ key, record }];
	});
	const [only] = records;
	if (only === undefined || records.length > 1) return own;
	const { record } = only.record;
	const names = Object.keys(
		(record as { readonly blueprint: AnyBlueprint }).blueprint.properties,
	);
	return new Map([
		...names.map((key) => {
			const sensitive = sensitivePathOf(record as unknown as AnyBlueprint, [
				key,
			]);
			return [
				key,
				{
					reference: at(at(result, only.key), key),
					...(sensitive === undefined ? {} : { sensitive }),
				},
			] as const;
		}),
		...own,
	]);
}

/** The steps of the hook `when`, over the use case `compiled`. */
function hookStep(
	when: "before" | "after",
	{ use, sensitive }: ReadHook,
	compiled: UseCaseCompilation,
	result: unknown,
	refuse: Refuse,
): readonly Step[] {
	const { blueprint, context } = compiled as {
		readonly blueprint: AnyBlueprint;
		readonly context?: AnyBlueprint;
	};
	const response = compiled.response as UseCaseCompilation["response"];
	const clear = Object.keys(sensitive);
	const input = keysOf(blueprint, (key) => `$input.${key}`);
	const answer = when === "after" ? answeredKeys(response, result) : new Map();
	const unusedOf = (known: (key: string) => boolean): void => {
		const unused = clear.find((key) => !known(key));
		if (unused !== undefined) {
			refuse(`says why it reads "${unused}", which it is not given`);
		}
	};

	if (!isUseCaseLike(use)) {
		const top = [
			blueprint,
			...(context === undefined ? [] : [context]),
			...(when === "after" && isBlueprint(response) ? [response] : []),
		];
		unusedOf((key) =>
			top.some(({ properties }) => Object.hasOwn(properties, key)),
		);
		const call = async (
			given: unknown,
			answered: unknown,
			options: { readonly context?: unknown },
		): Promise<void> => {
			const base = {
				input: shown(blueprint, given, clear),
				context: shown(context, options.context, clear),
			};
			if (when === "before" || response === undefined) {
				await (use as FormulaHookFunction)(Object.freeze(base));
				return;
			}
			const parsed = parseField(
				response as BlueprintField,
				answered,
				[],
				"response",
				true,
			);
			// The use case is about to refuse its own answer.
			if (parsed.issues) return;
			await (use as FormulaHookFunction)(
				Object.freeze({
					...base,
					result: isBlueprint(response)
						? shown(response, parsed.value, clear)
						: hookCopyOf(maskValueOf(response as BlueprintField, parsed.value)),
				}),
			);
		};
		return [
			when === "before"
				? {
						run: NAMES.before,
						fn: (given: unknown, options: { readonly context?: unknown }) =>
							call(given, undefined, options),
						args: ["$input"],
					}
				: {
						run: NAMES.after,
						fn: call,
						args: ["$input", result ?? null],
					},
		];
	}

	const taken: Record<string, unknown> = {};
	const properties = use.blueprint.properties as IBlueprintCollection;
	for (const [key, field] of Object.entries(properties)) {
		const source = [answer.get(key), input.get(key)].find(
			(each) => each?.reference !== undefined,
		);
		if (source === undefined) {
			if (isOptional(field)) continue;
			refuse(
				`takes "${key}", which is neither in the input of the use case${when === "after" ? " nor in what it answers" : ""}`,
			);
		}
		const { reference, sensitive: path } = source as KeySource;
		if (path !== undefined && !Object.hasOwn(sensitive, key)) {
			refuse(
				`takes "${key}", which ${path === key ? "is" : `holds "${path}", which is`} sensitive: say why with { use, sensitive: { ${key}: "..." } }, or leave it out of its input`,
			);
		}
		taken[key] = reference;
	}
	unusedOf((key) => Object.hasOwn(taken, key));
	const held = Object.entries(taken).filter(
		([key]) => !isScalar(properties[key]),
	);
	if (held.length === 0) return [{ call: NAMES[when], input: taken }];
	// An object or a record would be the one the use case goes on with.
	const copies = `${NAMES[when]}Input`;
	return [
		{
			run: copies,
			fn: (...values: readonly unknown[]) =>
				Object.fromEntries(
					held.map(([key], index) => [key, hookCopyOf(values[index])]),
				),
			args: held.map(([, reference]) => reference),
			as: copies,
		},
		{
			call: NAMES[when],
			input: {
				...taken,
				...Object.fromEntries(held.map(([key]) => [key, `$${copies}.${key}`])),
			},
		},
	];
}

const isScalar = (field: BlueprintField | undefined): boolean =>
	isProperty(field) && isScalarProperty(field);

const isOptional = (field: BlueprintField): boolean =>
	(field as { readonly optional?: boolean }).optional === true ||
	(field as { readonly type?: { readonly optional?: boolean } }).type
		?.optional === true;

/** Where `before` goes in `steps`: after the checks they start with, as that of the owner. */
function startOf(steps: readonly Step[]): number {
	const first = steps.findIndex(
		(step) => !Object.hasOwn(step, "find") && !Object.hasOwn(step, "ensure"),
	);
	const checks = first === -1 ? steps : steps.slice(0, first);
	return checks.findLastIndex((step) => Object.hasOwn(step, "ensure")) + 1;
}

/**
 * What runs around the use case `target` of a formula, for the plugin that
 * makes it; `undefined` when nothing does. @internal
 */
export function hooksOf(
	{ before, after }: FormulaPartAround,
	{ origin, part, source, useCases }: AroundTarget,
): UseCaseAround | undefined {
	const read = (
		when: "before" | "after",
		hook: ReadHook | undefined,
	): ReadHook | undefined =>
		hook && {
			...hook,
			use: resolvedUse(
				hook.use,
				`${when}.${part} of "${origin.formula}"`,
				useCases,
				source,
			),
		};
	const held = { before: read("before", before), after: read("after", after) };
	if (held.before === undefined && held.after === undefined) return undefined;
	const refuseOf = (when: string): Refuse => {
		const refuse = refuseWith(source);
		return (reason) =>
			refuse(`${when}.${part} of the formula "${origin.formula}" ${reason}`);
	};
	return {
		key: held,
		apply: (compiled, keeps) => {
			if (compiled.steps === undefined) {
				refuseOf(held.before === undefined ? "after" : "before")(
					"cannot run: the use case answers in parts, which has no steps to run it between. Replace it",
				);
			}
			const steps: Step[] = [...compiled.steps];
			const dependencies: Record<string, unknown> = {
				...compiled.dependencies,
			};
			const errors = new Set(compiled.errors ?? []);
			for (const when of ["after", "before"] as const) {
				const hook = held[when];
				if (hook === undefined) continue;
				const refuse = refuseOf(when);
				const name = NAMES[when];
				if (
					Object.hasOwn(dependencies, name) ||
					everyStep(steps as never).some(([, step]) => step.run === name)
				) {
					refuse(`cannot run: the use case already has a "${name}"`);
				}
				const last = steps.at(-1);
				const result = last?.return;
				if (when === "after") {
					const answers = everyStep(steps as never).filter(([, step]) =>
						Object.hasOwn(step, "return"),
					).length;
					if (
						answers > 1 ||
						(answers === 1 &&
							(!Object.hasOwn(last as Step, "return") ||
								last?.when !== undefined))
					) {
						refuse(
							"cannot run: the use case may answer before its last step. Replace it, or react to an event of the entity",
						);
					}
					if (keeps) {
						refuse(
							"cannot run: what the use case writes stands even when the call is refused, so nothing could take it back",
						);
					}
				}
				const added = hookStep(when, hook, compiled, result, refuse);
				steps.splice(
					when === "before"
						? startOf(steps)
						: last !== undefined && Object.hasOwn(last, "return")
							? steps.length - 1
							: steps.length,
					0,
					...added,
				);
				if (isUseCaseLike(hook.use)) {
					dependencies[name] = hook.use;
					for (const error of hook.use.errors) errors.add(error);
				}
			}
			return {
				...compiled,
				dependencies: dependencies as UseCaseCompilation["dependencies"],
				...(errors.size === 0 ? {} : { errors: [...errors] }),
				steps,
			};
		},
	};
}

/** A class that takes the place of a use case of a formula, and which. */
interface Replaced {
	readonly origin: FormulaOrigin;
	readonly repository: AnyRepository;
	/** How it is not as the part, in every resource that has it so far. */
	described: FormulaReplaced;
}

const replaced = new WeakMap<object, Replaced>();
/** What all of `each`, of the same part, say of it. @internal */
export function joinedReplaced(
	each: readonly [FormulaReplaced, ...FormulaReplaced[]],
): FormulaReplaced {
	const all = (key: "differs" | "wider") => {
		const names = [...new Set(each.flatMap((one) => one[key] ?? []))];
		return names.length === 0 ? {} : { [key]: Object.freeze(names) };
	};
	return Object.freeze({
		part: each[0].part,
		...all("differs"),
		...all("wider"),
	});
}

/** What each function made of each use case of a formula. */
const replacements = new WeakMap<object, Map<unknown, unknown>>();

/** The use case of a formula that `UseCase`, or the class an application made it from, takes the place of. @internal */
export function replacedBy(UseCase: unknown): Replaced | undefined {
	for (
		let current = UseCase;
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		const found = replaced.get(current);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** The use case of a formula that `UseCase` is, or takes the place of. @internal */
export function formulaServedBy(UseCase: unknown):
	| {
			readonly origin: FormulaOrigin;
			readonly part: string;
			readonly repository: AnyRepository;
	  }
	| undefined {
	const instead = replacedBy(UseCase);
	if (instead !== undefined) {
		const { origin, repository, described } = instead;
		return { origin, repository, part: described.part };
	}
	const made = useCaseOriginOf(UseCase);
	return made?.formula === undefined
		? undefined
		: {
				origin: made.formula,
				part: made.formula.useCase,
				repository: made.repository,
			};
}

const listed = (names: readonly string[]): string =>
	names.length < 2
		? names.join()
		: `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The options formulas add to a part that a replacement has to keep: each as `differs` names it. */
const guardNamesOf = (
	guards: Readonly<Record<string, unknown>>,
): readonly string[] => [
	...new Set(
		Object.keys(guards).map((option) =>
			option === "owner" ? "owner" : "options",
		),
	),
];

/** Whether `UseCase` still does what `guards`, the options formulas add to `Part`, ask. */
function keepsGuards(
	UseCase: AnyUseCaseClass,
	repository: AnyRepository,
	guards: Readonly<Record<string, unknown>>,
): boolean {
	const made = useCaseOriginOf(UseCase);
	return (
		made !== undefined &&
		isAsMade(UseCase) &&
		findState(made.repository) === findState(repository) &&
		keepsFormulaOptions(guards, made.options)
	);
}

/**
 * The use case that takes the place of `Part`, the one of a formula, once it
 * is known to be as it, or to say where it is not. What cannot be compared
 * counts as wider. @internal
 */
export function replacementOf(
	Part: AnyUseCaseClass,
	{ use, access, differs }: NonNullable<FormulaPartAround["replace"]>,
	{ origin, part, source, useCases }: AroundTarget,
	repository: AnyRepository,
	guards: Readonly<Record<string, unknown>>,
): {
	readonly useCase: AnyUseCaseClass;
	/** How it is not as the part in this resource; `undefined` when it is the part. */
	readonly replaces?: FormulaReplaced;
} {
	const at = `replace.${part} of the formula "${origin.formula}"`;
	const refuse: Refuse = (reason) => refuseWith(source)(`${at} ${reason}`);
	const given = resolvedUse(
		use,
		`replace.${part} of "${origin.formula}"`,
		useCases,
		source,
	);
	let UseCase: unknown = given;
	if (!isUseCaseLike(given)) {
		const known = replacements.get(Part) ?? new Map<unknown, unknown>();
		replacements.set(Part, known);
		if (!known.has(given)) known.set(given, (given as FormulaReplacing)(Part));
		UseCase = known.get(given);
	}
	if (!isUseCaseLike(UseCase)) {
		return refuse(
			"must be a use case class, or a function that gives one of the class it is given",
		);
	}
	if (UseCase === Part) return { useCase: Part };

	const found = differencesOf(UseCase, Part);
	const unkept = keepsGuards(UseCase, repository, guards)
		? []
		: guardNamesOf(guards);
	const scope = losesScope(UseCase, repository) ? ["scope"] : [];
	const lost = [...unkept, ...scope];
	const undeclared = [
		...found.filter((name) => name !== "access"),
		...lost,
	].filter((name) => !differs.includes(name));
	const changes = accessChangesOf(Part.access, UseCase.access).flatMap(
		({ effect, detail }) => (effect === "stronger" ? [] : [detail]),
	);
	if (access !== undefined) {
		if (!sameAccess(UseCase.access, access)) {
			refuse(
				`says "${UseCase.useCaseName}" has the access ${JSON.stringify(access)}, and it has ${JSON.stringify(UseCase.access) ?? "none"}: make the two the same`,
			);
		}
	} else if (found.includes("access")) {
		refuse(
			`has another access in "${UseCase.useCaseName}"${changes.length === 0 ? "" : ` that lets more through, or may (${changes.join("; ")})`}: give it that of the part, ${JSON.stringify(Part.access)}, or say who may call it, with { use, access: ${JSON.stringify(UseCase.access) ?? "{ ... }"} }`,
		);
	}
	if (undeclared.length > 0) {
		refuse(
			`has another ${listed(undeclared)} in "${UseCase.useCaseName}"${undeclared.includes("scope") ? " (it depends on a repository of the entity that does not keep the tenants apart as the one of the part does)" : ""}${undeclared.some((name) => unkept.includes(name)) ? ` (formulas add ${listed(Object.keys(guards))} to the part, and nothing says that the other use case keeps it)` : ""}: make the two the same, or say so, with { use, differs: ${JSON.stringify(undeclared)} }`,
		);
	}

	const known = replacedBy(UseCase);
	if (
		known !== undefined &&
		(known.origin.formula !== origin.formula ||
			known.described.part !== part ||
			findState(known.repository) !== findState(repository))
	) {
		refuse(
			`has "${UseCase.useCaseName}", which already takes the place of "${known.described.part}" of the formula "${known.origin.formula}": give each a use case of its own`,
		);
	}
	const wider = [
		...changes,
		...scope.map(
			() =>
				"it depends on a repository of the entity without the scope that keeps the tenants of the part apart",
		),
		...unkept.map((name) =>
			name === "owner"
				? "the formula keeps the part for the owner, and nothing says that this use case does"
				: "nothing says that this use case keeps the options formulas add to the part",
		),
		...(found.includes("limits") ? ["it has other limits"] : []),
		...(found.includes("input")
			? ["it takes another input, which may reach more"]
			: []),
		...(found.includes("context") ? [contextChangeOf(Part, UseCase)] : []),
		...(found.includes("response")
			? answerChangesOf(Part, UseCase, repository)
			: []),
	];
	const other = [
		...found.filter((name) => name !== "access"),
		...lost,
		...(access !== undefined && found.includes("access") ? ["access"] : []),
	];
	const replaces: FormulaReplaced = Object.freeze({
		part,
		...(other.length === 0 ? {} : { differs: Object.freeze(other) }),
		...(wider.length === 0 ? {} : { wider: Object.freeze(wider) }),
	});
	// Another resource may have it with another access: neither hides the other.
	if (known === undefined) {
		replaced.set(UseCase, { origin, repository, described: replaces });
	} else known.described = joinedReplaced([known.described, replaces]);
	return { useCase: UseCase, replaces };
}

/** How the context of `UseCase` may let through more than that of `Part`. */
function contextChangeOf(
	Part: AnyUseCaseClass,
	UseCase: AnyUseCaseClass,
): string {
	const keysIn = ({ context }: AnyUseCaseClass): readonly string[] =>
		Object.keys(context?.properties ?? {});
	const lost = keysIn(Part).filter((key) => !keysIn(UseCase).includes(key));
	return lost.length === 0
		? "it takes another context, and may not tell its callers apart as the part does"
		: `it does not take ${lost.map((key) => `"${key}"`).join(", ")} of the context, by which the part tells its callers apart`;
}

/** What the answer of `UseCase` may show that the one of `Part` does not. */
function answerChangesOf(
	Part: AnyUseCaseClass,
	UseCase: AnyUseCaseClass,
	repository: AnyRepository,
): readonly string[] {
	const shows = shownKeysOf(UseCase.response, Part.response, repository.entity);
	return shows.length === 0
		? ["it answers something else, which may show more"]
		: shows.map((path) => `its answer shows "${path}", a sensitive key`);
}
