/**
 * `replace`, `before` and `after` of an entry of `formulas` (#690): what takes
 * the place of a use case of a formula, or runs around it, as a spec writes
 * it, as the core reads it, and as the code gives it to `resourceOf`.
 */
import {
	type AnyRecordClass,
	blueprintOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
	useCaseOf,
} from "@afora/core";
import {
	accessChangesOf,
	type FormulaDescriptor,
	type FormulaPartAround,
	type FormulaPlan,
	formulasOf,
	InvalidFormula,
	type PlacedUseCase,
} from "@afora/core/experimental";
import { fieldsOfDecl } from "./graph";
import { isImportObject, parseImportRef } from "./provider";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import type { ResolvedSpec } from "./spec/types";
import type { DeclarationBuilder } from "./validators/build";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];
type Refuse = (at: Path, message: string) => undefined;

/** The keys of an entry that say it. */
export const AROUND_KEYS = ["replace", "before", "after"] as const;
type AroundKey = (typeof AROUND_KEYS)[number];

/** What a spec can say of a replacement; how another input or answer is, it cannot. */
const DIFFERENCES = [
	"errors",
	"idempotent",
	"limits",
	"owner",
	"scope",
	"options",
];

const IMPORT =
	'{ "import": "./file.ts#exportName" }: the module, relative to the output directory or a package, "#" and the exported name';

/** Whether `use`, the name an entity has something by, is an import. */
const isImportName = (use: string): boolean => use.includes("#");

/** The replacement `value`, as the core takes it. */
function replacementOf(value: unknown, at: Path, refuse: Refuse) {
	if (!isObject(value) || parseImportRef(value.import) === undefined) {
		return refuse(at, `What replaces a use case is ${IMPORT}.`);
	}
	const { import: use, access, differs, ...rest } = value;
	const [stray] = Object.keys(rest);
	if (stray !== undefined) {
		return refuse(
			[...at, stray],
			`"${stray}" is not valid here. Valid keys: import, access, differs.`,
		);
	}
	if (access !== undefined && !isObject(access)) {
		return refuse(
			[...at, "access"],
			'"access" is who may call the use case that replaces it: { "scopes": ["posts:publish"] }.',
		);
	}
	if (
		differs !== undefined &&
		(!Array.isArray(differs) ||
			differs.some((name) => !DIFFERENCES.includes(name as string)))
	) {
		return refuse(
			[...at, "differs"],
			`"differs" is a list of ${DIFFERENCES.join(", ")}. A use case with another route, input, response or context is one of your own: leave the part out with "without", and declare it in "useCases".`,
		);
	}
	return { use: use as string, access, differs };
}

/** The hook `value`, as the core takes it. */
function hookOf(value: unknown, at: Path, refuse: Refuse) {
	const given = typeof value === "string" ? { use: value } : value;
	const shape = `What runs before or after a use case is the name of a declared one, { "use": name }, or ${IMPORT}, with "sensitive" for the sensitive keys it is given.`;
	if (!isObject(given)) return refuse(at, shape);
	const { use, import: from, sensitive, ...rest } = given;
	const [stray] = Object.keys(rest);
	const reference = isImportObject(given)
		? parseImportRef(from) !== undefined && use === undefined
		: typeof use === "string" && use !== "" && !isImportName(use);
	if (stray !== undefined || !reference) return refuse(at, shape);
	if (
		sensitive !== undefined &&
		(!isObject(sensitive) ||
			Object.values(sensitive).some(
				(reason) => typeof reason !== "string" || reason.trim() === "",
			))
	) {
		return refuse(
			[...at, "sensitive"],
			'"sensitive" is an object: a key -> why the hook reads it.',
		);
	}
	return { use: (from ?? use) as string, sensitive };
}

/** `value` without what is `undefined`. */
const definedOf = (value: Json): Json =>
	Object.fromEntries(
		Object.entries(value).filter(([, item]) => item !== undefined),
	);

/**
 * What the entry `given`, at `path`, puts in the place of the use cases of its
 * formula, or around them, as the core takes it; `undefined` once `refuse`
 * told what is wrong.
 */
export function aroundInEntry(
	given: Json,
	path: Path,
	refuse: Refuse,
): Json | undefined {
	const read: Json = {};
	for (const key of AROUND_KEYS) {
		const held = given[key];
		if (held === undefined) continue;
		if (!isObject(held)) {
			return refuse(
				[...path, key],
				`"${key}" is an object: a use case of the formula -> what goes there.`,
			);
		}
		const parts: Json = {};
		for (const [part, value] of Object.entries(held)) {
			const at = [...path, key, part];
			const one =
				key === "replace"
					? replacementOf(value, at, refuse)
					: hookOf(value, at, refuse);
			if (one === undefined) return undefined;
			parts[part] = definedOf(one);
		}
		read[key] = parts;
	}
	return read;
}

/** The first part of the entity `Entity` that code replaces, or runs around, in a way no spec can say. */
export function codeAroundOf(
	Entity: unknown,
):
	| { readonly formula: string; readonly key: string; readonly part: string }
	| undefined {
	for (const descriptor of formulasOf(Entity)) {
		for (const key of AROUND_KEYS) {
			for (const [part, one] of Object.entries(descriptor[key] ?? {})) {
				const said =
					one.code !== true &&
					(key === "replace"
						? replacementOf(writtenOf(key, one), [], () => undefined)
						: hookOf(writtenOf(key, one), [], () => undefined)) !== undefined;
				if (!said) return { formula: descriptor.name, key, part };
			}
		}
	}
	return undefined;
}

/** `one`, as an entity describes it, as a spec writes it. */
function writtenOf(
	key: AroundKey,
	{ use, code: _, ...rest }: { readonly use: string; readonly code?: true },
): Json {
	return key === "replace" || isImportName(use)
		? { import: use, ...rest }
		: { use, ...rest };
}

/** What `descriptor` says of the use cases of its formula, as a spec writes it. @experimental */
export const aroundInSpec = (
	descriptor: Pick<FormulaDescriptor, AroundKey>,
): Json =>
	Object.fromEntries(
		AROUND_KEYS.flatMap((key) =>
			descriptor[key] === undefined
				? []
				: [
						[
							key,
							Object.fromEntries(
								Object.entries(descriptor[key]).map(([part, one]) => [
									part,
									structuredClone(writtenOf(key, one)),
								]),
							),
						],
					],
		),
	);

/** `replace`, `before` and `after` of an entry in one form, their parts in order. */
export function canonicalAround(entry: Json): Json {
	const written = (key: AroundKey, value: unknown): unknown => {
		if (!isObject(value)) return value;
		const { differs, sensitive, ...rest } = value;
		const one = {
			...rest,
			...(Array.isArray(differs) && differs.length > 0 ? { differs } : {}),
			...(isObject(sensitive) && Object.keys(sensitive).length > 0
				? { sensitive }
				: {}),
		} as Json;
		return key !== "replace" &&
			Object.keys(one).length === 1 &&
			typeof one.use === "string"
			? one.use
			: one;
	};
	return Object.fromEntries(
		AROUND_KEYS.flatMap((key) => {
			const held = Object.entries(isObject(entry[key]) ? entry[key] : {});
			return held.length === 0
				? []
				: [
						[
							key,
							Object.fromEntries(
								held
									.sort(([a], [b]) => (a < b ? -1 : 1))
									.map(([part, value]) => [part, written(key, value)]),
							),
						],
					];
		}),
	);
}

/** The names by which the use cases of `plan` have what is around them. */
export const aroundNamesOf = (
	plan: FormulaPlan | undefined,
): readonly string[] => [
	...new Set(
		(plan?.parts ?? []).flatMap(({ around }) =>
			Object.values(around ?? {}).map(({ use }) => String(use)),
		),
	),
];

/** `useCases` of a resource over the entity of `plan`: each name with what `referenceOf` writes for the import or the use case. */
export const aroundInCode = <Reference>(
	plan: FormulaPlan | undefined,
	referenceOf: (
		name: string,
		from: { readonly import: string } | undefined,
	) => Reference,
): readonly (readonly [string, Reference])[] =>
	aroundNamesOf(plan).map((name) => [
		name,
		referenceOf(name, isImportName(name) ? { import: name } : undefined),
	]);

/** What takes the place of a served use case, or runs around it, for who reads it. */
export interface ServedAround {
	readonly replace?: {
		readonly use: string;
		/** What it says to be other than in the part. */
		readonly differs: readonly string[];
		/** What lets more through than the part, or may. */
		readonly wider: readonly string[];
	};
	readonly before?: Hooked;
	readonly after?: Hooked;
}

interface Hooked {
	readonly use: string;
	readonly sensitive: Readonly<Record<string, string>>;
}

/** What is said of the use case `place`; `undefined` when nothing is. */
export function servedAround({
	around,
	access,
}: PlacedUseCase): ServedAround | undefined {
	if (around === undefined) return undefined;
	const { replace, before, after } = around;
	const hooked = (hook: NonNullable<FormulaPartAround["before"]>): Hooked => ({
		use: String(hook.use),
		sensitive: hook.sensitive,
	});
	return {
		...(replace === undefined
			? {}
			: {
					replace: {
						use: String(replace.use),
						differs: [
							...(replace.access === undefined ? [] : ["access"]),
							...replace.differs,
						],
						wider: [
							...(replace.access === undefined
								? []
								: accessChangesOf(access, replace.access)
							).flatMap(({ effect, detail }) =>
								effect === "stronger" ? [] : [detail],
							),
							...replace.differs.flatMap((name) => WIDER[name] ?? []),
						],
					},
				}),
		...(before === undefined ? {} : { before: hooked(before) }),
		...(after === undefined ? {} : { after: hooked(after) }),
	};
}

const WIDER: Readonly<Record<string, string>> = {
	owner: "the formula keeps the part for the owner, and this use case may not",
	options: "it may not keep the options formulas add to the part",
	scope:
		"it depends on a repository of the entity without the scope that keeps the tenants of the part apart, or may",
	limits: "it has other limits",
};

/** What `around` says, a line for each. */
export function aroundLines(
	around: ServedAround | undefined,
): readonly string[] {
	if (around === undefined) return [];
	const { replace, before, after } = around;
	const hook = (when: string, hooked: Hooked | undefined): string[] =>
		hooked === undefined
			? []
			: [
					`${when} it runs ${hooked.use}${Object.entries(hooked.sensitive)
						.map(([key, reason]) => `, which reads "${key}": ${reason}`)
						.join("")}`,
				];
	return [
		...(replace === undefined
			? []
			: [
					`replaced by ${replace.use}${replace.differs.length === 0 ? "" : `, with another ${replace.differs.join(", ")}`}`,
				]),
		...hook("before", before),
		...hook("after", after),
	];
}

/** What a reader has to look at first: what lets more through, what code replaces, and the sensitive keys code reads. */
export function aroundAttention(
	at: string,
	around: ServedAround | undefined,
): readonly string[] {
	if (around === undefined) return [];
	const { replace, before, after } = around;
	return [
		...(replace?.wider ?? []).map(
			(detail) => `WIDER: ${at} is replaced by ${replace?.use}: ${detail}.`,
		),
		...(replace === undefined
			? []
			: [
					`REPLACED: ${at} runs ${replace.use}, not the use case of the formula: what it does is not compared.`,
				]),
		...[before, after].flatMap((hook) =>
			Object.entries(hook?.sensitive ?? {}).map(
				([key, reason]) =>
					`SENSITIVE: ${hook?.use} reads "${key}" around ${at}: ${reason}`,
			),
		),
	];
}

/** What an entry of `formulas`, as a spec or `describe()` has it, puts in the place of each part or around it: `"publish" replaced by ...`. */
export function entryAround(entry: unknown): readonly string[] {
	if (!isObject(entry)) return [];
	return AROUND_KEYS.flatMap((key) => {
		const held = entry[key];
		return Object.entries(isObject(held) ? held : {}).map(([part, one]) => {
			const use = isObject(one) ? (one.import ?? one.use) : one;
			return key === "replace"
				? `"${part}" replaced by ${String(use)}`
				: `${String(use)} ${key} "${part}"`;
		});
	});
}

/** The parts of an entry with something in their place or around them. */
export const aroundPartsOf = (entry: unknown): readonly string[] => [
	...new Set(
		AROUND_KEYS.flatMap((key) =>
			isObject(entry) && isObject(entry[key]) ? Object.keys(entry[key]) : [],
		),
	),
];

/** What is around the use cases of `formula` in the entities a spec and those it extends write. */
export function aroundFormula(
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> | undefined,
	formula: string,
): readonly string[] {
	const entities =
		isObject(spec) && isObject(spec.entities) ? spec.entities : {};
	return [
		...Object.entries(entities).flatMap(([name, declared]) => {
			const list = isObject(declared) ? declared.formulas : undefined;
			return (Array.isArray(list) ? list : []).flatMap((entry) =>
				isObject(entry) && entry.use === formula
					? entryAround(entry).map((line) => `${name}: ${line}`)
					: [],
			);
		}),
		...Object.values(extended ?? {}).flatMap((one) =>
			aroundFormula(one.spec, one.extends, formula),
		),
	];
}

/** The options formulas add to the part `place` that what replaces it does not say it may lose. */
export const unsaidGuardsOf = ({
	guards,
	around,
}: PlacedUseCase): readonly string[] =>
	around?.replace === undefined
		? []
		: [
				...new Set(
					Object.keys(guards).map((option) =>
						option === "owner" ? "owner" : "options",
					),
				),
			].filter((name) => !around.replace?.differs.includes(name));

/** The input and the errors of the use case `name`, for the core to compare. */
function hookClass(name: string, scope: Scope, builder: DeclarationBuilder) {
	const decl = scope.decls.get(name) as Decl;
	const { input } = decl.spec;
	const blueprint =
		typeof input === "string"
			? builder.declaration(input)
			: builder.blueprint(
					fieldsOfDecl({
						...decl,
						kind: "blueprint",
						spec: isObject(input) ? input : { fields: {} },
					}) ?? {},
				);
	return class extends useCaseOf({
		name,
		blueprint: blueprint as never,
		response: blueprintOf(() => ({})),
	}) {
		async execute() {
			return {};
		}
	};
}

/**
 * Why what is around the use cases of `plan` cannot be, as the core says it
 * once it has the repository of `Entity` and the use cases; `undefined` when
 * it can, and when a spec does not say enough to know. A function, and what
 * replaces a use case, are code: they are compared as the application loads.
 */
export function aroundRefusal(
	plan: FormulaPlan,
	Entity: AnyRecordClass,
	resource: { readonly path: string; readonly access?: unknown },
	repository: Json,
	scope: Scope,
	builder: DeclarationBuilder,
): string | undefined {
	const hooked = plan.parts.some(
		({ around }) => around?.before !== undefined || around?.after !== undefined,
	);
	if (!hooked) return undefined;
	try {
		const useCases = Object.fromEntries(
			aroundInCode(plan, (name, from) =>
				from === undefined
					? hookClass(name, scope, builder)
					: // A hook of a function reads nothing here, and a part replaced by itself is compared with nothing.
						(part: unknown) => part,
			),
		);
		const actions = new Set(
			plan.parts.flatMap(({ kind, value }) => {
				if (kind !== "useCase") return [];
				const { plugin } = value as { readonly plugin: unknown };
				const made =
					typeof plugin === "string"
						? (StdUseCases.plugins as unknown as Json)[plugin]
						: plugin;
				return (made as { requires: { actions: readonly string[] } }).requires
					.actions;
			}),
		);
		const Repository = repositoryOf({
			entity: Entity,
			actions: [...actions],
			...(repository.deletion === undefined
				? {}
				: { deletion: repository.deletion }),
			...(repository.indexes === undefined
				? {}
				: { indexes: repository.indexes }),
		} as never);
		(resourceOf as unknown as (...args: unknown[]) => (ctx: unknown) => void)(
			Repository,
			{
				path: resource.path,
				actions: [],
				...(resource.access === undefined ? {} : { access: resource.access }),
				useCases,
			},
		)(StdUseCases.context);
		return undefined;
	} catch (error) {
		return error instanceof InvalidFormula &&
			/^.*(before|after)\./.test(error.message)
			? error.message
			: undefined;
	}
}
