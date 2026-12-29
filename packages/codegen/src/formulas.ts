/**
 * Formulas in a spec (#652): `entities.<Name>.formulas` and
 * `commands.<Name>.resources`. `expandFormulas` writes what they give as the
 * plain declarations every reader knows, by the plan and the places the core
 * itself computes; `foldFormulas` takes them out again, so that what is
 * written and generated names the formula.
 */
import { type AnyRecordClass, StdRecordPlugins } from "@afora/core";
import {
	type AnyFormula,
	checkRepositoryRequirements,
	FormulaConflict,
	type FormulaDescriptor,
	type FormulaEntry,
	type FormulaKeyKind,
	type FormulaOrigin,
	type FormulaPlan,
	type FormulaRequirement,
	FormulaRequirementMissing,
	FormulaSensitiveKey,
	formulaEntriesOf,
	formulaOf,
	formulaOfDescriptor,
	formulaPlanOf,
	formulasOf,
	InvalidFormula,
	InvalidFormulaOption,
	joinedFormulaOptions,
	keepsFormulaOptions,
	OpaqueFormulaKey,
	operationNamesOf,
	placeFormulas,
	StdFormulas,
	TRANSFER_TAKES,
	withFormulaIndexes,
} from "@afora/core/experimental";
import { recordPlugin } from "./catalog";
import {
	AROUND_KEYS,
	aroundInEntry,
	aroundInSpec,
	aroundLines,
	aroundNamesOf,
	aroundRefusal,
	canonicalAround,
	type ServedAround,
	servedAround,
	unsaidGuardsOf,
} from "./formula-around";
import { textOf } from "./formula-data";
import { installedFormulas, keepFormulasOf } from "./formula-installed";
import { useCaseNamesOf } from "./graph";
import { pointerOf } from "./json-patch";
import { type Decl, issue, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type {
	ResolvedSpec,
	Spec,
	SpecFix,
	SpecIssue,
	SpecPatchOperation,
} from "./spec/types";
import { DeclarationBuilder, Unbuildable } from "./validators/build";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

/** `value` when it is an object, and an empty one otherwise. */
const plain = (value: unknown): Json => (isObject(value) ? value : {});

/** The operations a resource gives, in their order. */
const RESOURCE_ACTIONS = ["create", "get", "list", "update", "delete"] as const;
type ResourceAction = (typeof RESOURCE_ACTIONS)[number];

const RESOURCE_KEYS = ["path", "actions", "access", "names"];

/** The keys of an entry that are not options of its formula. */
const ENTRY_KEYS = ["use", "without", ...AROUND_KEYS];

/** The options of a standard use case that a spec writes beside `options`. */
const BESIDE_OPTIONS = [
	"description",
	"tags",
	"deprecated",
	"idempotent",
	"limits",
	"live",
];

/** The formulas a spec names, and what makes each with its options. */
export interface SpecFormulas {
	readonly formulas: object;
	readonly context: object;
}

/** The names of the formulas a spec can list. */
const formulaNames = (catalog: SpecFormulas): string[] =>
	Object.keys(catalog.formulas);

/** What was written in the place of the formulas of a spec, to take it out again. */
interface Expansion {
	/** Where each declaration that belongs to a formula or its resource is. */
	readonly folded: Path[];
	/** What formulas and resources get wrong, at the paths of the author. */
	readonly issues: SpecIssue[];
	/** Entities whose class could not be made, which another issue explains. */
	readonly unread: Path[];
	/** Repositories whose resource could not be read: what it needs of them is not known. */
	readonly unserved: Set<string>;
	/** The resources over entities with no formulas. */
	readonly plain: Path[];
	/** Standard use cases written by hand that lose the options of a formula, by name; wrong once a command serves them. */
	readonly losing: Map<string, SpecIssue>;
	/** Those of them a spec that this one extends declares: told where a command serves each. */
	readonly inherited: Set<string>;
	/** The keys formulas use of which the kind and the sensitivity are not known. */
	readonly unchecked: SpecIssue[];
	/** What the formulas of each entity give it, by its name; none for one that cannot be read. */
	readonly plans: Map<string, FormulaPlan>;
	/** The operations the resources gave their commands. */
	readonly served: ServedOperation[];
	/** The use cases of formulas a resource gives no access. */
	readonly silent: SilentUseCase[];
}

/** An operation a resource gives a command. */
export interface ServedOperation {
	readonly command: string;
	/** Its name in the command. */
	readonly operation: string;
	/** Its name in the resource: a part of a formula, or a standard operation. */
	readonly part: string;
	/** The use case it is, by name. */
	readonly useCase: string;
	readonly repository: string;
	/** The formulas that give it, or that add options to it. */
	readonly origins: readonly FormulaOrigin[];
	/** What takes its place, or runs around it. */
	readonly around?: ServedAround;
}

/** A use case of a formula that a resource serves with nothing said of who may call it. */
export interface SilentUseCase {
	readonly command: string;
	readonly repository: string;
	readonly part: string;
}

/** The expansion of a spec, by the object `deriveSpec` gives. */
const expansions = new WeakMap<object, Expansion>();
/** An entity as its author wrote it, by the one with the plugins of its formulas. */
const written = new WeakMap<object, Json>();

/** Whether the formulas of `spec` were already written out. */
export const isExpanded = (spec: object): boolean => expansions.has(spec);

/** What the formulas of the complete spec `spec` give, and where its resources serve it. */
export const expansionOf = (
	spec: object,
): Pick<Expansion, "plans" | "served" | "silent" | "issues"> | undefined =>
	expansions.get(spec);

/** Whether every resource of the complete spec `spec` was read, so that its use cases are all there. */
export function resourcesRead(spec: object): boolean {
	const expansion = expansions.get(spec);
	return (
		expansion === undefined ||
		(expansion.issues.length === 0 &&
			expansion.unread.length === 0 &&
			expansion.unserved.size === 0)
	);
}

/** Says that `to` is `from` with more filled in. */
export function keepExpansion(from: object, to: object): void {
	const expansion = expansions.get(from);
	if (expansion !== undefined) expansions.set(to, expansion);
	keepFormulasOf(to);
}

/** What `deriveSpec` fills in a spec with. */
export interface FormulaDraft {
	spec: Json;
	set(
		path: Path,
		value: unknown,
		from: readonly Path[],
		origin?: FormulaOrigin,
	): void;
}

/** Which packages were not read, for a formula nobody has. */
export function unreadText(): string {
	const { unread = [] } = installedFormulas();
	if (unread.length === 0) return "";
	const more = unread.length - 5;
	return ` Not read, as they are not installed or are linked from outside the project: ${unread.slice(0, 5).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Give the formulas of one with --formulas.`;
}

/** Whether the field of the option `key` of `formula` is sensitive. */
const isSecret = (formula: AnyFormula, key: string): boolean =>
	(
		formula.options[key] as {
			readonly field?: { readonly type?: { readonly sensitive?: boolean } };
		}
	)?.field?.type?.sensitive === true;

const isEnvironmentName = (value: unknown): boolean =>
	isObject(value) &&
	Object.keys(value).join() === "env" &&
	typeof value.env === "string" &&
	value.env !== "";

/**
 * The first sensitive option a formula of `Entity` was given in code, which
 * `describe()` does not show and a spec cannot hold.
 */
export function secretOptionOf(
	Entity: unknown,
): { readonly formula: string; readonly option: string } | undefined {
	for (const descriptor of formulasOf(Entity)) {
		const [held] =
			Object.entries(descriptor.options ?? {}).find(
				([, value]) => typeof value === "function",
			) ?? [];
		if (held !== undefined) {
			return { formula: descriptor.name, option: held };
		}
	}
	return undefined;
}

/** The entry of `formulas` that `value` writes; its mistakes go to `issues`. */
function entryOf(
	value: unknown,
	path: Path,
	issues: SpecIssue[],
	catalog: SpecFormulas = installedFormulas(),
): FormulaEntry | undefined {
	const formulas = catalog.formulas as Readonly<Record<string, AnyFormula>>;
	const refuse = (at: Path, code: string, message: string): undefined => {
		issues.push(issue(at, code, message));
		return undefined;
	};
	const given = typeof value === "string" ? { use: value } : value;
	if (!isObject(given) || typeof given.use !== "string") {
		return refuse(
			path,
			"invalid_formula",
			'An entry of "formulas" is the name of a formula, or { "use": name, "without": [parts] } with its options beside them.',
		);
	}
	const { use: name, without } = given;
	if (!Object.hasOwn(formulas, name)) {
		issues.push(
			issue(
				path,
				"unknown_formula",
				name === "illustrated"
					? '"illustrated" of @afora/storage/images is declared in TypeScript: an afora.json cannot say it yet. Keep the entity, and what serves it, in TypeScript.'
					: `"${name}" is not a formula. Available: ${formulaNames(catalog).join(", ")}.${unreadText()}`,
				{ name, among: formulaNames(catalog) },
			),
		);
		return undefined;
	}
	if (
		without !== undefined &&
		(!Array.isArray(without) ||
			without.some((part) => typeof part !== "string"))
	) {
		return refuse(
			[...path, "without"],
			"invalid_formula",
			'"without" is a list of names of parts of the formula.',
		);
	}
	const formula = formulas[name] as AnyFormula;
	const options = Object.fromEntries(
		Object.entries(given).filter(([key]) => !ENTRY_KEYS.includes(key)),
	);
	const known = Object.keys(formula.options);
	const [stray] = Object.keys(options).filter((key) => !known.includes(key));
	if (stray !== undefined) {
		issues.push(
			issue(
				[...path, stray],
				"invalid_formula_option",
				`"${stray}" is not an option of the formula "${name}", which takes ${known.length === 0 ? "none" : known.join(", ")}.`,
				{ name: stray, among: [...known, ...ENTRY_KEYS] },
			),
		);
		return undefined;
	}
	const literal = Object.keys(options).find(
		(key) => isSecret(formula, key) && !isEnvironmentName(options[key]),
	);
	if (literal !== undefined) {
		return refuse(
			[...path, literal],
			"invalid_formula_option",
			`"${literal}" of the formula "${name}" is sensitive: a spec never holds its value. Give { "env": "NAME" }, the variable of the environment that does.`,
		);
	}
	const make = (catalog.context as Readonly<Record<string, unknown>>)[name];
	const use =
		known.length === 0
			? formula
			: (make as (options: Json) => AnyFormula)(options);
	const around = aroundInEntry(given, path, (at, message) =>
		refuse(at, "invalid_formula", message),
	);
	if (around === undefined) return undefined;
	return without === undefined && Object.keys(around).length === 0
		? use
		: ({
				use,
				...(without === undefined ? {} : { without }),
				...around,
			} as FormulaEntry);
}

/** `value` with its first letter in capitals. */
const capitalized = (value: string): string =>
	value.charAt(0).toUpperCase() + value.slice(1);

/** The own declarations of `kind`. */
const ownOf = (scope: Scope, kind: Decl["kind"]): Decl[] =>
	[...scope.decls.values()].filter(
		(decl) => decl.kind === kind && decl.via === undefined,
	);

/** What the core throws for formulas, as an issue at `path`; `undefined` for any other error. */
function issueOf(
	error: unknown,
	path: Path,
	meant?: { readonly name: unknown; readonly among: Iterable<string> },
): SpecIssue | undefined {
	if (error instanceof FormulaConflict) {
		return issue(path, "formula_conflict", error.message);
	}
	if (error instanceof InvalidFormulaOption) {
		return issue(path, "invalid_formula_option", error.message, meant);
	}
	if (error instanceof InvalidFormula) {
		return issue(path, "invalid_formula", error.message);
	}
	if (error instanceof FormulaRequirementMissing) {
		return issue(path, "formula_requirement_missing", error.message);
	}
	if (error instanceof FormulaSensitiveKey) {
		return issue(path, "formula_sensitive_key", error.message);
	}
	if (error instanceof OpaqueFormulaKey) {
		return issue(
			path,
			"formula_opaque_key",
			`${error.message} Declare it in "properties" by what it holds, or write in TypeScript what the formula gives.`,
		);
	}
	return undefined;
}

/** The formula `error` names, when it names one. */
const formulaOfError = (error: unknown): string | undefined =>
	error instanceof FormulaConflict ||
	error instanceof InvalidFormulaOption ||
	error instanceof FormulaRequirementMissing ||
	error instanceof FormulaSensitiveKey ||
	error instanceof OpaqueFormulaKey
		? error.details.formula
		: undefined;

/** Where the formula `name` is in `listed`; -1 when it is not. */
const entryIndexOf = (
	listed: readonly unknown[],
	name: string | undefined,
): number =>
	name === undefined
		? -1
		: listed.findIndex(
				(entry) => entry === name || (isObject(entry) && entry.use === name),
			);

/** A fix someone has to look at: it changes what the entity is. */
const reviewed = (...ops: SpecPatchOperation[]): SpecFix => ({
	safety: "review",
	ops,
});

/** A field of each kind of key that has one spelling. */
const FIELD_OF_KIND: Readonly<Partial<Record<FormulaKeyKind, unknown>>> = {
	text: "text",
	email: "email",
	integer: "integer",
	number: "number",
	boolean: "boolean",
	date: "date",
	dateTime: "dateTime",
	money: { money: {} },
};

/** What gives the entity `name`, written as `own`, what a formula requires; `undefined` when nothing does alone. */
function requirementFix(
	name: string,
	own: Json,
	requirement: FormulaRequirement,
): SpecFix | undefined {
	const at = ["entities", name];
	const listed = (key: "plugins" | "unique", value: string): SpecFix =>
		reviewed(
			Array.isArray(own[key])
				? { op: "add", path: pointerOf([...at, key, "-"]), value }
				: { op: "add", path: pointerOf([...at, key]), value: [value] },
		);
	switch (requirement.kind) {
		case "plugin":
			return recordPlugin(requirement.name) !== undefined
				? listed("plugins", requirement.name)
				: undefined;
		case "unique":
			return isObject(own.fields) && Object.hasOwn(own.fields, requirement.name)
				? listed("unique", requirement.name)
				: undefined;
		case "key": {
			const value = FIELD_OF_KIND[requirement.takes];
			return requirement.found !== undefined ||
				value === undefined ||
				!isObject(own.fields)
				? undefined
				: reviewed({
						op: "add",
						path: pointerOf([...at, "fields", requirement.name]),
						value,
					});
		}
		default:
			return undefined;
	}
}

/** The keys formulas use of which a spec does not say enough. */
type UncheckedKeys = NonNullable<FormulaPlan["unchecked"]>;

/** The `names` of a resource are not those of its operations. */
class InvalidResourceNames extends Error {}

/** Writes out the formulas and the resources of one spec. */
class Expander {
	readonly expansion: Expansion = {
		folded: [],
		issues: [],
		unread: [],
		unserved: new Set(),
		plain: [],
		losing: new Map(),
		inherited: new Set(),
		unchecked: [],
		plans: new Map(),
		served: [],
		silent: [],
	};
	private readonly scope: Scope;
	private readonly builder: DeclarationBuilder;
	/** The entries of each entity, read once, with where they are. */
	private readonly entries = new Map<object, readonly FormulaEntry[]>();
	private readonly plans = new Map<string, FormulaPlan | null | undefined>();
	/** The use cases the resources gave, with what each is. */
	private readonly made = new Map<string, string>();
	/** Those a formula gives, or adds options to. */
	private readonly origins = new Set<string>();

	constructor(
		private readonly draft: FormulaDraft,
		extended: Readonly<Record<string, ResolvedSpec>>,
		private readonly formulas: SpecFormulas,
	) {
		this.scope = scopeOf(draft.spec, extended, []);
		// The class is made as the generated code makes it: by its formulas.
		this.builder = new DeclarationBuilder(this.scope, (spec) => {
			const own = written.get(spec) ?? spec;
			return { spec: own, formulas: this.entriesOf(own) };
		});
	}

	private entriesOf(spec: Json, path?: Path): readonly FormulaEntry[] {
		const known = this.entries.get(spec);
		if (known !== undefined) return known;
		const listed = Array.isArray(spec.formulas) ? spec.formulas : [];
		const issues = path === undefined ? [] : this.expansion.issues;
		if (path !== undefined && listed !== spec.formulas) {
			issues.push(
				issue(
					path,
					"invalid_formula",
					'"formulas" is a list: ["publishable"], or [{ "use": "publishable", "without": ["unpublish"] }].',
				),
			);
		}
		const entries = listed.flatMap(
			(entry, index) =>
				entryOf(entry, [...(path ?? []), index], issues, this.formulas) ?? [],
		);
		this.entries.set(spec, entries);
		return entries;
	}

	/** What the formulas of the entity `name` give it: `undefined` without any, `null` when they cannot be read. */
	private planOf(name: string): FormulaPlan | null | undefined {
		if (this.plans.has(name)) return this.plans.get(name);
		const decl = this.scope.decls.get(name);
		if (decl?.kind !== "entity") return undefined;
		const own = written.get(decl.spec) ?? decl.spec;
		const path = ["entities", name, "formulas"];
		let plan: FormulaPlan | null | undefined;
		if (own.formulas !== undefined) {
			const before = this.expansion.issues.length;
			const entries = this.entriesOf(
				own,
				decl.via === undefined ? path : undefined,
			);
			if (this.expansion.issues.length > before) plan = null;
			else if (entries.length > 0) {
				try {
					plan = formulaPlanOf(this.builder.declaration(name)) ?? null;
					if (decl.via === undefined) {
						this.unchecked(name, own, [
							...(plan?.unchecked ?? []),
							...this.viewed(name, plan),
						]);
					}
				} catch (error) {
					plan = null;
					this.refuse(
						error,
						path,
						own.formulas as readonly unknown[],
						() =>
							error instanceof FormulaRequirementMissing
								? requirementFix(name, own, error.details.requirement)
								: undefined,
						Object.keys(isObject(own.fields) ? own.fields : {}),
					);
				}
			}
		}
		this.plans.set(name, plan);
		if (plan) this.expansion.plans.set(name, plan);
		return plan;
	}

	/**
	 * The keys that may be sensitive in the views the formulas of `plan` make
	 * for the entity `name`. One that is sensitive throws, as it does in an
	 * application; anything else wrong with a view is told when it is loaded.
	 */
	private viewed(name: string, plan: FormulaPlan | null): UncheckedKeys {
		const keys: UncheckedKeys[number][] = [];
		for (const part of plan?.parts ?? []) {
			if (part.kind !== "view") continue;
			const { formula } = part.origin;
			try {
				part.value(this.builder.declaration(name) as never, (key) =>
					keys.push({ formula, key }),
				);
			} catch (error) {
				if (error instanceof FormulaSensitiveKey) throw error;
			}
		}
		return keys;
	}

	/** Warns of the keys of the entity `name` that its formulas use and whose kind and sensitivity are not known. */
	private unchecked(name: string, own: Json, keys: UncheckedKeys): void {
		const told = new Set<string>();
		for (const { formula, key } of keys) {
			const id = `${formula} ${key}`;
			if (told.has(id)) continue;
			told.add(id);
			this.expansion.unchecked.push(
				issue(
					[
						"entities",
						name,
						"formulas",
						entryIndexOf(own.formulas as readonly unknown[], formula),
					],
					"formula_key_unchecked",
					`The formula "${formula}" uses "${key}", an opaque property: its kind, and whether it is sensitive, are checked when the application is loaded, not here.`,
				),
			);
		}
	}

	/** Refuses the repository `name` for what the formulas of its entity require of it. */
	private requirements({ name, spec }: Decl): void {
		if (typeof spec.entity !== "string") return;
		const plan = this.planOf(spec.entity);
		if (!plan?.repository) return;
		const path = ["repositories", name];
		try {
			checkRepositoryRequirements(name, spec.entity, plan, {
				tenant: spec.scope !== undefined,
				deletion: spec.deletion === "soft" ? "soft" : "hard",
			});
		} catch (error) {
			this.refuse(error, path, undefined, () =>
				error instanceof FormulaRequirementMissing &&
				error.details.requirement.kind === "deletion"
					? reviewed({
							op: "add",
							path: pointerOf([...path, "deletion"]),
							value: "soft",
						})
					: undefined,
			);
		}
	}

	/** Tells `error`, at the entry of `listed` it names when it names one, with what `fixOf` gives. */
	private refuse(
		error: unknown,
		path: Path,
		listed?: readonly unknown[],
		fixOf?: () => SpecFix | undefined,
		keys?: readonly string[],
	) {
		const index =
			listed === undefined ? -1 : entryIndexOf(listed, formulaOfError(error));
		const at = index < 0 ? path : [...path, index];
		const entry = listed?.[index];
		const option =
			error instanceof InvalidFormulaOption &&
			isObject(entry) &&
			Object.hasOwn(entry, error.details.option)
				? error.details.option
				: undefined;
		// An option may name keys of the entity, one of which was misspelled.
		const named = option === undefined ? [] : [(entry as Json)[option]].flat();
		const told = issueOf(
			error,
			option === undefined ? at : [...at, option],
			keys === undefined
				? undefined
				: {
						name: named.find((name) => !keys.includes(name as string)),
						among: keys,
					},
		);
		const fix = fixOf?.();
		const found =
			told === undefined || fix === undefined ? told : { ...told, fix };
		if (found !== undefined) {
			const written =
				error instanceof FormulaConflict && error.details.part === "plugin";
			this.expansion.issues.push(
				written
					? {
							...found,
							message: `${found.message} "formulas" applies it: take it out of "plugins", with whatever else a spec read with its derived values shows as given by the formula.`,
						}
					: found,
			);
		} else if (error instanceof Unbuildable || error instanceof Error) {
			this.expansion.unread.push(path);
		} else throw error;
	}

	run(): Expansion {
		const entities = ownOf(this.scope, "entity");
		// Read first: a class may hold another entity.
		for (const { name, spec } of entities) {
			if (spec.formulas !== undefined) this.planOf(name);
		}
		for (const { name, spec } of entities) this.plugins(name, spec);
		for (const repository of ownOf(this.scope, "repository")) {
			this.indexes(repository);
			this.requirements(repository);
		}
		this.byHand();
		this.files();
		for (const command of ownOf(this.scope, "command")) {
			if (command.spec.resources !== undefined) this.resources(command);
		}
		this.references();
		return this.expansion;
	}

	/** The record plugins, after those the entity lists. */
	private plugins(name: string, spec: Json): void {
		const plan = this.planOf(name);
		if (!plan) return;
		const { plugins } = this.builder.declaration(name) as AnyRecordClass & {
			readonly plugins: readonly { readonly name: string }[];
		};
		let at = Array.isArray(spec.plugins) ? spec.plugins.length : 0;
		for (const plugin of plugins) {
			const origin = plan.plugins[plugin.name];
			if (
				origin === undefined ||
				(Array.isArray(spec.plugins) && spec.plugins.includes(plugin.name))
			) {
				continue;
			}
			this.draft.set(
				["entities", name, "plugins", at++],
				plugin.name,
				[this.entryPath(name, spec, origin)],
				origin,
			);
		}
		const made = (this.draft.spec.entities as Json)[name] as Json;
		if (made !== spec) written.set(made, spec);
	}

	/** Where the author lists the formula of `origin`. */
	private entryPath(name: string, spec: Json, { formula }: FormulaOrigin) {
		const listed = spec.formulas as readonly unknown[];
		return [
			"entities",
			name,
			"formulas",
			listed.findIndex(
				(entry) =>
					entry === formula || (isObject(entry) && entry.use === formula),
			),
		];
	}

	private indexes({ name, spec }: Decl): void {
		if (typeof spec.entity !== "string") return;
		const plan = this.planOf(spec.entity);
		if (!plan?.parts.some((part) => part.kind === "index")) return;
		const path = ["repositories", name, "indexes"];
		try {
			const all = withFormulaIndexes(
				name,
				this.builder.declaration(spec.entity),
				spec.indexes,
			) as Json;
			for (const part of plan.parts) {
				if (part.kind !== "index") continue;
				this.draft.set(
					[...path, part.name],
					all[part.name],
					[["repositories", name]],
					part.origin,
				);
				this.expansion.folded.push([...path, part.name]);
			}
		} catch (error) {
			this.refuse(error, path);
		}
	}

	/** Refuses a standard use case written by hand without the options a formula adds to it, as a command does. */
	private byHand(): void {
		for (const { name, spec, kind, via } of this.scope.decls.values()) {
			if (kind !== "useCase") continue;
			const entity = this.scope.decls.get(String(spec.repository))?.spec.entity;
			const plan = typeof entity === "string" ? this.planOf(entity) : undefined;
			const part = plan?.parts.find(
				(part) =>
					part.kind === "operation" &&
					part.name === spec.generic &&
					!keepsFormulaOptions(part.value, spec.options),
			);
			if (part === undefined) continue;
			if (via !== undefined) this.expansion.inherited.add(name);
			this.expansion.losing.set(
				name,
				issue(
					["useCases", name],
					"formula_conflict",
					`The formula "${part.origin.formula}" of "${entity}" adds options to "${part.name}", which "${name}" would lose: serve it with "resources" of a command${part.kept ? "" : `, or leave the options out of the entity with { "use": "${part.origin.formula}", "without": ["${part.name}"] }`}.`,
				),
			);
		}
	}

	/**
	 * Refuses, over an entity with formulas, what the core refuses of `export`
	 * and `import`: an option of a formula that they cannot take, or one given
	 * otherwise, a column a formula leaves out of `create`, and a file that
	 * belongs to nobody.
	 */
	private files(): void {
		for (const { name, spec, kind } of this.scope.decls.values()) {
			if (kind !== "useCase") continue;
			const { generic } = spec;
			const operation =
				generic === "export"
					? "list"
					: generic === "import" || generic === "importRun"
						? "create"
						: undefined;
			if (operation === undefined) continue;
			const entity = this.scope.decls.get(String(spec.repository))?.spec.entity;
			const plan = typeof entity === "string" ? this.planOf(entity) : undefined;
			if (!plan) continue;
			const invalid = (key: string | undefined, message: string): void => {
				this.expansion.issues.push(
					issue(
						["useCases", name, "options", ...(key === undefined ? [] : [key])],
						"invalid_generic_option",
						message,
					),
				);
			};
			const written = (spec.options ?? {}) as Record<string, unknown>;
			const { options, problem } = joinedFormulaOptions(
				plan.parts,
				operation,
				{ ...written, ...(spec.access ? { access: spec.access } : {}) },
				TRANSFER_TAKES[operation === "list" ? "export" : "import"],
			);
			if (problem !== undefined) {
				invalid(undefined, `"${name}": ${problem}.`);
				continue;
			}
			if (
				written.job !== undefined &&
				options.owner === undefined &&
				options.requester === undefined
			) {
				invalid(
					undefined,
					'A file belongs to who asked for it: give "owner", or "requester": { "context": "userId" }.',
				);
			}
			if (operation === "create") {
				this.importedColumns(String(entity), plan, options, invalid);
			}
		}
	}

	/** A column of an import that a formula leaves out of `create`, sets there or fills with the owner. */
	private importedColumns(
		entity: string,
		plan: FormulaPlan,
		options: Readonly<Record<string, unknown>>,
		invalid: (key: string, message: string) => void,
	): void {
		const { columns } = options;
		if (!Array.isArray(columns)) return;
		const declared = (this.scope.decls.get(entity)?.spec.fields ??
			{}) as object;
		for (const part of plan.parts) {
			if (part.kind !== "operation" || part.name !== "create") continue;
			const {
				omit = [],
				values = {},
				owner,
			} = part.value as {
				readonly omit?: readonly string[];
				readonly values?: Readonly<Record<string, unknown>>;
				readonly owner?: { readonly key?: string };
			};
			const left = new Set([
				...omit,
				...Object.keys(values),
				...(owner === undefined ? [] : [owner.key ?? "ownerId"]),
			]);
			const column = columns.find(
				(column): column is string =>
					typeof column === "string" &&
					(left.has(column) ||
						(!Object.hasOwn(declared, column) &&
							left.has(column.replace(/Id$/, "")))),
			);
			if (column === undefined) continue;
			invalid(
				"columns",
				`"${column}" is left out of create by the formula "${part.origin.formula}" of "${entity}": no file gives it.`,
			);
			return;
		}
	}

	/** The use cases of each resource of a command, and its operations. */
	private resources({ name, spec }: Decl): void {
		const path = ["commands", name, "resources"];
		const { issues } = this.expansion;
		if (!isObject(spec.resources)) {
			issues.push(
				issue(
					path,
					"invalid_resource",
					'"resources" is an object: the name of a repository -> { "path": "/posts" }.',
				),
			);
			return;
		}
		const operations = new Map<string, string>(
			Object.keys(isObject(spec.useCases) ? spec.useCases : {}).map(
				(operation) => [operation, '"useCases"'],
			),
		);
		for (const [repository, given] of Object.entries(spec.resources)) {
			const at = [...path, repository];
			const resource = this.resourceOf(repository, given, at);
			const plan = resource && this.planOf(resource.entity);
			// The formulas themselves are told to be wrong.
			if (resource === undefined || plan === null) {
				this.expansion.unserved.add(repository);
				continue;
			}
			try {
				if (plan) this.around(plan, repository, resource, at);
				this.serve(name, repository, resource, plan, at, operations);
			} catch (error) {
				this.expansion.unserved.add(repository);
				if (error instanceof InvalidFormula) {
					for (const part of error.details.withoutAccess ?? []) {
						this.expansion.silent.push({ command: name, repository, part });
					}
				}
				if (error instanceof InvalidResourceNames) {
					issues.push(
						issue([...at, "names"], "invalid_resource", `${error.message}.`),
					);
				} else this.refuse(error, at);
			}
		}
	}

	/** A resource as it is written, checked. */
	private resourceOf(
		repository: string,
		given: unknown,
		path: Path,
	):
		| {
				readonly entity: string;
				readonly path: string;
				readonly actions: readonly ResourceAction[];
				readonly access?: unknown;
				readonly names?: unknown;
		  }
		| undefined {
		const { issues } = this.expansion;
		const before = issues.length;
		const decl = this.scope.decls.get(repository);
		if (decl?.kind !== "repository") {
			issues.push(
				issue(
					path,
					decl ? "wrong_kind" : "unknown_repository",
					decl
						? `"${repository}" is a ${decl.kind}; a resource is served over a repository.`
						: `"${repository}" is not a declared repository.`,
					{
						name: repository,
						among: [...this.scope.decls.values()]
							.filter(({ kind }) => kind === "repository")
							.map((other) => other.name),
					},
				),
			);
			return undefined;
		}
		if (!isObject(given)) {
			issues.push(
				issue(
					path,
					"invalid_resource",
					'A resource is { "path": "/posts" }, with "actions" and "access" if they are not all of them.',
				),
			);
			return undefined;
		}
		for (const key of Object.keys(given)) {
			if (RESOURCE_KEYS.includes(key)) continue;
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: ${RESOURCE_KEYS.join(", ")}.`,
					{ name: key, among: RESOURCE_KEYS },
				),
			);
		}
		if (typeof given.path !== "string" || !given.path.startsWith("/")) {
			issues.push(
				issue(
					[...path, "path"],
					"invalid_resource",
					'"path" is required and starts with "/": "/posts".',
				),
			);
		}
		const { actions = RESOURCE_ACTIONS, access, names } = given;
		if (
			!Array.isArray(actions) ||
			new Set(actions).size !== actions.length ||
			actions.some((action) => !RESOURCE_ACTIONS.includes(action as never))
		) {
			issues.push(
				issue(
					[...path, "actions"],
					"invalid_resource",
					`"actions" is a list of ${RESOURCE_ACTIONS.join(", ")}, each once.`,
				),
			);
		}
		if (access !== undefined && !isObject(access)) {
			issues.push(
				issue(
					[...path, "access"],
					"invalid_access",
					'"access" is one declaration for every operation, or one by operation: { "publish": { "scopes": ["posts:publish"] } }.',
				),
			);
		}
		if (issues.length > before || typeof decl.spec.entity !== "string") {
			return undefined;
		}
		return {
			entity: decl.spec.entity,
			path: given.path as string,
			actions: actions as readonly ResourceAction[],
			...(access === undefined ? {} : { access }),
			...(names === undefined ? {} : { names }),
		};
	}

	/** Refuses what is around the use cases of `plan` that a spec can tell to be wrong. */
	private around(
		plan: FormulaPlan,
		repository: string,
		{ entity, ...resource }: NonNullable<ReturnType<Expander["resourceOf"]>>,
		path: Path,
	): void {
		const names = aroundNamesOf(plan);
		if (names.length === 0) return;
		const decl = this.scope.decls.get(entity) as Decl;
		const at = decl.via === undefined ? ["entities", entity, "formulas"] : path;
		const refuse = (code: string, message: string, name?: string): void => {
			this.expansion.issues.push(
				issue(
					at,
					code,
					message,
					name === undefined
						? undefined
						: {
								name,
								among: ownOf(this.scope, "useCase").map((each) => each.name),
							},
				),
			);
		};
		const imported = names.find((name) => name.includes("#"));
		if (decl.via !== undefined && imported !== undefined) {
			refuse(
				"invalid_formula",
				`"${entity}" of "${decl.via}" has "${imported}" around a use case, a file beside the code of that spec: serve the entity by a command there.`,
			);
			return;
		}
		for (const name of names) {
			if (name.includes("#")) continue;
			const kind = this.scope.decls.get(name)?.kind;
			if (kind === "useCase") continue;
			refuse(
				kind === undefined ? "unknown_use_case" : "wrong_kind",
				`"${name}", which runs around a use case of a formula of "${entity}", ${kind === undefined ? "is not a declared use case" : `is not a use case, but declared as: ${kind}`}.`,
				name,
			);
			return;
		}
		const refusal = aroundRefusal(
			plan,
			this.builder.declaration(entity) as AnyRecordClass,
			resource,
			(this.scope.decls.get(repository) as Decl).spec,
			this.scope,
			this.builder,
		);
		if (refusal !== undefined) refuse("invalid_formula", refusal);
	}

	private serve(
		command: string,
		repository: string,
		resource: NonNullable<ReturnType<Expander["resourceOf"]>>,
		plan: FormulaPlan | undefined,
		path: Path,
		operations: Map<string, string>,
	): void {
		const { entity, actions } = resource;
		if (!plan) this.expansion.plain.push(path);
		if (
			actions.length === 0 &&
			!plan?.parts.some(({ kind }) => kind === "useCase")
		) {
			this.expansion.issues.push(
				issue(
					[...path, "actions"],
					"invalid_resource",
					`The resource "${repository}" gives no operation: "actions" is empty, and "${entity}" has no formula that gives a use case. List some, or leave the resource out.`,
				),
			);
			return;
		}
		const placed = placeFormulas(
			plan ?? { formulas: [], parts: [], plugins: {} },
			{ source: repository, ...resource },
		);
		const useCases = [
			...actions.map((action) => {
				const added = placed.operations[action];
				return {
					operation: action as string,
					generic: action as string,
					options: added?.options ?? {},
					route: placed.routeOf(action),
					access: placed.accessOf(action),
					origin: added?.origins[0],
					origins: added?.origins ?? [],
					around: undefined as ServedAround | undefined,
				};
			}),
			...placed.useCases.map((place) => {
				const { name, plugin, options, origin } = place;
				const unsaid = unsaidGuardsOf(place);
				if (unsaid.length > 0) {
					throw new InvalidFormula({
						source: repository,
						details: {
							reason: `"${name}" of the formula "${origin.formula}" is replaced by code, and formulas add ${Object.keys(place.guards).join(", ")} to it, which nothing says that the code keeps: see that it does, and say so with "differs": ${JSON.stringify(unsaid)}`,
						},
					});
				}
				return {
					operation: name,
					generic: typeof plugin === "string" ? plugin : plugin.name,
					options,
					route: place.route,
					access: place.around?.replace?.access ?? place.access,
					origin: origin as FormulaOrigin | undefined,
					origins: [origin],
					around: servedAround(place),
				};
			}),
		];
		const operationOf = operationNamesOf(
			resource.names,
			useCases.map(({ operation }) => operation),
			(reason) => {
				throw new InvalidResourceNames(reason);
			},
		);
		for (const useCase of useCases) {
			const { generic, route, access, origin } = useCase;
			const operation = operationOf[useCase.operation] as string;
			const refuse = (code: string, message: string): void => {
				this.expansion.issues.push(issue(path, code, message));
			};
			const owner = operations.get(operation);
			if (owner !== undefined) {
				refuse(
					"formula_conflict",
					origin === undefined
						? `The operation "${operation}" of "${command}" is given by this resource and by ${owner}: call it something else with "names" of the resource, as { "${useCase.operation}": "..." }, leave it out of its "actions", or serve the resource by another command.`
						: `The formula "${origin.formula}" gives the operation "${operation}", which ${owner} of "${command}" gives too: call one of them something else, this one with "names" of the resource, as { "${useCase.operation}": "..." }, or leave the part out of the entity with "without".`,
				);
				continue;
			}
			operations.set(operation, `the resource "${repository}"`);
			const { name = `${capitalized(generic)}${entity}`, ...options } =
				useCase.options as Json;
			const beside = Object.fromEntries(
				BESIDE_OPTIONS.flatMap((key) => {
					const value = options[key];
					delete options[key];
					return value === undefined ? [] : [[key, value]];
				}),
			);
			const spec = {
				generic,
				repository,
				...(Object.keys(options).length > 0 ? { options } : {}),
				...beside,
				...(route === undefined ? {} : { route: { ...route } }),
				...(access === undefined ? {} : { access }),
			};
			const said = JSON.stringify(spec);
			const known = this.made.get(name as string);
			if (known === undefined) {
				const taken = this.scope.decls.get(name as string);
				if (taken !== undefined) {
					refuse(
						"formula_conflict",
						`The resource "${repository}" makes the use case "${name}", a name the ${taken.kind} "${name}" already has: rename yours, or leave "${operation}" out.`,
					);
					continue;
				}
				this.made.set(name as string, said);
				if (origin !== undefined) this.origins.add(name as string);
				this.draft.set(["useCases", name as string], spec, [path], origin);
				if (plan) this.expansion.folded.push(["useCases", name as string]);
			} else if (known !== said) {
				refuse(
					"formula_conflict",
					this.expansion.served.some(
						(place) => place.command === command && place.useCase === name,
					)
						? `The resource "${repository}" makes two use cases named "${name}", one of them for "${operation}": leave one out.`
						: `Another resource of "${repository}" makes "${name}" with another path or access: serve each operation of a repository by one resource.`,
				);
				continue;
			}
			const at = ["commands", command, "useCases", operation];
			this.draft.set(at, name, [path], origin);
			if (plan) this.expansion.folded.push(at);
			this.expansion.served.push({
				command,
				operation,
				part: useCase.operation,
				useCase: name as string,
				repository,
				origins: useCase.origins,
				...(useCase.around === undefined ? {} : { around: useCase.around }),
			});
			if (origin !== undefined) this.route(command, operation, route, path);
		}
	}

	/** Refuses a route another operation of the command has. */
	private route(
		command: string,
		operation: string,
		route: { readonly method: string; readonly path?: string } | undefined,
		path: Path,
	): void {
		const keyOf = (given: unknown): string | undefined =>
			isObject(given) && typeof given.path === "string"
				? `${String(given.method).toUpperCase()} ${given.path.replace(/\{[^}]*\}/g, "{}")}`
				: undefined;
		const own = keyOf(route);
		if (own === undefined) return;
		const { commands, useCases } = this.draft.spec as Record<string, Json>;
		const held = (commands as Record<string, Json>)[command]?.useCases as Json;
		for (const [other, name] of Object.entries(held)) {
			if (typeof name !== "string" || name === held[operation]) continue;
			const declared =
				(useCases?.[name] as Json | undefined) ??
				this.scope.decls.get(name)?.spec;
			if (keyOf(declared?.route) !== own) continue;
			this.expansion.issues.push(
				issue(
					path,
					"formula_conflict",
					`The operations "${operation}" and "${other}" of "${command}" have the same route, ${String(route?.method).toUpperCase()} ${route?.path}.`,
				),
			);
		}
	}

	/** Refuses a declaration that names a use case only a resource has. */
	private references(): void {
		const made = new Set(
			this.expansion.folded
				.filter(([collection]) => collection === "useCases")
				.map(([, name]) => name),
		);
		const useCases = this.draft.spec.useCases as Record<string, Json>;
		if (made.size === 0) return;
		const refuse = (path: Path, name: string): void => {
			this.expansion.issues.push(
				issue(
					path,
					"formula_use_case",
					`"${name}" is made by a resource over an entity with formulas, and is a use case of its command only. To use it here, declare one of your own, under another name${this.origins.has(name) ? `, and leave "${useCases[name]?.generic}" out of the entity with "without"` : `, and leave "${useCases[name]?.generic}" out of the "actions" of the resource`}.`,
				),
			);
		};
		for (const decl of ownOf(this.scope, "useCase")) {
			for (const name of new Set(useCaseNamesOf(decl))) {
				if (made.has(name)) refuse(["useCases", decl.name], name);
			}
		}
		for (const { name, spec } of ownOf(this.scope, "command")) {
			for (const [operation, held] of Object.entries(
				isObject(spec.useCases) ? spec.useCases : {},
			)) {
				if (made.has(held as string)) {
					refuse(["commands", name, "useCases", operation], held as string);
				}
			}
		}
	}
}

/** Whether an entity of one of `extended`, at any depth, has formulas. */
const inheritsFormulas = (
	extended: Readonly<Record<string, ResolvedSpec>>,
): boolean =>
	Object.values(isObject(extended) ? extended : {}).some(
		(resolved) =>
			isObject(resolved) &&
			((isObject(resolved.spec) &&
				Object.values(plain(resolved.spec.entities)).some(
					(entity) => isObject(entity) && entity.formulas !== undefined,
				)) ||
				inheritsFormulas(resolved.extends ?? {})),
	);

/**
 * Writes what the formulas and the resources of the spec of `draft` give as
 * plain declarations: record plugins, indexes, standard use cases and the
 * operations of a command. A spec with neither, which extends none with
 * formulas, is left as it is.
 */
export function expandFormulas(
	draft: FormulaDraft,
	extended: Readonly<Record<string, ResolvedSpec>>,
	catalog: SpecFormulas = installedFormulas(),
): void {
	const { spec } = draft;
	const has = (collection: string, key: string): boolean =>
		isObject(spec[collection]) &&
		Object.values(spec[collection]).some(
			(value) => isObject(value) && value[key] !== undefined,
		);
	if (
		!has("entities", "formulas") &&
		!has("commands", "resources") &&
		!inheritsFormulas(extended)
	) {
		return;
	}
	const expansion = new Expander(draft, extended, catalog).run();
	// What the author wrote is never the key: they may change it and ask again.
	if (draft.spec === spec) draft.spec = { ...spec };
	expansions.set(draft.spec, expansion);
}

/** `found`, the issues of a complete spec, with what its formulas and resources get wrong. */
export function withFormulaIssues(
	spec: object,
	found: readonly SpecIssue[],
): SpecIssue[] {
	const expansion = expansions.get(spec);
	if (expansion === undefined) return [...found];
	const { issues, unread, unserved, losing, inherited } = expansion;
	const { commands } = spec as { readonly commands?: unknown };
	/** Where the commands serve the use case `name`. */
	const placesOf = (name: string): Path[] =>
		Object.entries(plain(commands)).flatMap(([command, declared]) =>
			Object.entries(plain(plain(declared).useCases)).flatMap(
				([operation, held]) =>
					held === name ? [["commands", command, "useCases", operation]] : [],
			),
		);
	const all = [
		// The actions a resource needs are derived once it can be read.
		...found.filter(
			({ path: [collection, name, key, ...rest] }) =>
				collection !== "repositories" ||
				key !== "actions" ||
				rest.length > 0 ||
				!unserved.has(String(name)),
		),
		...issues,
		...[...losing].flatMap(([name, lost]) => {
			const places = placesOf(name);
			if (inherited.has(name)) return places.map((path) => ({ ...lost, path }));
			return places.length > 0 ? [lost] : [];
		}),
	];
	// Its class cannot be made for a reason the rest of the validator tells.
	return all.length > 0
		? all
		: unread.map((path) =>
				issue(
					path,
					"invalid_formula",
					"The entity cannot be declared, so its formulas cannot be read.",
				),
			);
}

/** `target` without what is at `path`; what is left empty by it goes too. */
function without(target: Json, [key, ...rest]: Path): Json {
	const name = String(key);
	if (!Object.hasOwn(target, name)) return target;
	const { [name]: held, ...others } = target;
	if (rest.length === 0) return others;
	if (!isObject(held)) return target;
	const left = without(held, rest);
	return Object.keys(left).length === 0
		? others
		: Object.fromEntries(
				Object.entries(target).map(([other, value]) => [
					other,
					other === name ? left : value,
				]),
			);
}

/**
 * `normalized`, the canonical form of the complete spec `complete`, as an
 * author writes it: what formulas give is named by them alone.
 */
export function foldFormulas(normalized: Json, complete: object): Json {
	const expansion = expansions.get(complete);
	if (expansion === undefined) return normalized;
	let spec = normalized;
	for (const path of expansion.folded) spec = without(spec, path);
	const { entities } = complete as { readonly entities?: Json };
	for (const [name, entity] of Object.entries(entities ?? {})) {
		const own = isObject(entity) ? written.get(entity) : undefined;
		if (own === undefined) continue;
		const all = spec.entities as Record<string, Json>;
		const entry = all[name] as Json;
		const listed = Array.isArray(own.plugins) ? own.plugins : [];
		const kept = (entry.plugins as string[]).filter((plugin) =>
			listed.includes(plugin),
		);
		const folded = Object.fromEntries(
			Object.entries(entry).flatMap(([key, value]) =>
				key !== "plugins"
					? [[key, value]]
					: kept.length > 0
						? [[key, kept]]
						: [],
			),
		);
		spec = { ...spec, entities: { ...all, [name]: folded } };
	}
	return spec;
}

/**
 * `complete`, as `deriveSpec` gives it, as a spec that can be written back:
 * without what its formulas give. A resource over an entity with no formulas
 * is left out for the use cases it stands for, which are in the spec.
 */
export function writableSpec(complete: Spec): Spec {
	const expansion = expansions.get(complete);
	if (expansion === undefined) return complete;
	let spec = foldFormulas(complete as unknown as Json, complete);
	for (const path of expansion.plain) spec = without(spec, path);
	return spec as unknown as Spec;
}

/** `formulas` of an entity in one form: a name when there is nothing else to say. */
export function canonicalFormulas(value: unknown): { formulas?: unknown } {
	if (!Array.isArray(value) || value.length === 0) return {};
	return {
		formulas: value.map((entry) => {
			if (!isObject(entry)) return entry;
			const { use, without: left, ...rest } = entry;
			const around = canonicalAround(rest);
			const options = Object.fromEntries(
				Object.entries(rest).filter(
					([key]) => !(AROUND_KEYS as readonly string[]).includes(key),
				),
			);
			const names = Array.isArray(left) ? [...new Set(left)].sort() : [];
			const given = Object.entries(options).sort(([a], [b]) =>
				a < b ? -1 : 1,
			);
			return names.length === 0 &&
				given.length === 0 &&
				Object.keys(around).length === 0
				? use
				: {
						use,
						...Object.fromEntries(given),
						...(names.length > 0 ? { without: names } : {}),
						...around,
					};
		}),
	};
}

/** `names` of a resource without those that change nothing, in one order. */
function canonicalNames(names: unknown): { names?: unknown } {
	const given = Object.entries(isObject(names) ? names : {})
		.filter(([operation, name]) => operation !== name)
		.sort(([a], [b]) => (a < b ? -1 : 1));
	return given.length === 0 ? {} : { names: Object.fromEntries(given) };
}

/**
 * The `resources` of a command in one form, those over an entity with
 * formulas: any other is the use cases it stands for.
 */
export function canonicalResources(
	value: unknown,
	scope: Scope,
): { resources?: unknown } {
	if (!isObject(value)) return {};
	const kept = Object.entries(value).filter(([repository, resource]) => {
		const entity = scope.decls.get(repository)?.spec.entity;
		const declared =
			typeof entity === "string" ? scope.decls.get(entity) : undefined;
		const formulas = declared?.spec.formulas;
		return isObject(resource) && Array.isArray(formulas) && formulas.length > 0;
	}) as [string, Json][];
	if (kept.length === 0) return {};
	return {
		resources: Object.fromEntries(
			kept.map(([repository, { path, actions, access, names }]) => [
				repository,
				{
					path,
					actions: RESOURCE_ACTIONS.filter(
						(action) => !Array.isArray(actions) || actions.includes(action),
					),
					...(access === undefined ? {} : { access: structuredClone(access) }),
					...canonicalNames(names),
				},
			]),
		),
	};
}

/** Whether `access` of a resource is one by operation, or not there: one for all of it has no entries to add. */
const isByOperation = (access: unknown): boolean =>
	access === undefined ||
	(isObject(access) &&
		!Object.keys(access).some((key) => ACCESS.includes(key)) &&
		// An operation may be named "flag": the flag of one access for all is text.
		typeof access.flag !== "string");
const ACCESS = [
	"public",
	"scopes",
	"owner",
	"context",
	"tenant",
	"verified",
	"secondFactor",
];

/** The access the formulas of packages in `plan` give each operation of a resource, when it is one. */
function accessOfPackages(plan: FormulaPlan | undefined): Json {
	const { exports } = installedFormulas();
	const found: Json = {};
	for (const { kind, name, origin, value } of plan?.parts ?? []) {
		if (kind !== "useCase" && kind !== "operation") continue;
		const { access } = value as { readonly access?: unknown };
		if (access !== undefined && exports.has(origin.formula)) {
			found[name] = access;
		}
	}
	return found;
}

/**
 * The resource of `repository` in `command`, as the code is written: with who
 * may call each operation a formula of a package gives an access. A package
 * says it as data, and what was shown and checked by it is what runs, whatever
 * its code says.
 */
export function resourceInCode(
	spec: object,
	command: string,
	repository: string,
	resource: Json,
): Json {
	const expansion = expansions.get(spec);
	const { useCases, repositories } = spec as Record<string, Json>;
	const entity = plain(plain(repositories)[repository]).entity;
	const given = accessOfPackages(expansion?.plans.get(String(entity)));
	if (Object.keys(given).length === 0 || !isByOperation(resource.access)) {
		return resource;
	}
	const added = (expansion?.served ?? []).flatMap((place) =>
		place.command === command &&
		place.repository === repository &&
		Object.hasOwn(given, place.part)
			? [[place.part, plain(plain(useCases)[place.useCase]).access]]
			: [],
	);
	const access = { ...Object.fromEntries(added), ...plain(resource.access) };
	return Object.keys(access).length === 0 ? resource : { ...resource, access };
}

/** `access` of a resource over `Entity` without the entries `resourceInCode` wrote: they say what the formula does. */
export function accessInSpec(Entity: unknown, access: unknown): unknown {
	if (!isObject(access) || !isByOperation(access)) return access;
	const given = accessOfPackages(formulaPlanOf(Entity as AnyRecordClass));
	const own = Object.entries(access).filter(
		([operation, value]) =>
			!Object.hasOwn(given, operation) ||
			textOf(given[operation]) !== textOf(value),
	);
	return own.length === 0 ? undefined : Object.fromEntries(own);
}

/** `resources` in its shortest form: no `actions` when they are all of them. */
export function compactResources(command: Json): void {
	if (!isObject(command.resources)) return;
	for (const resource of Object.values(command.resources)) {
		if (
			isObject(resource) &&
			Array.isArray(resource.actions) &&
			resource.actions.length === RESOURCE_ACTIONS.length
		) {
			delete resource.actions;
		}
	}
}

/** Whether a spec can list the formula `name`. */
const isStdFormula = (name: string): boolean =>
	Object.hasOwn(StdFormulas.formulas, name);

/** What a formula says of itself, wherever it is imported from; `undefined` for one that data cannot tell. */
function saidBy(formula: AnyFormula): string | undefined {
	const std = StdRecordPlugins.plugins;
	// Those its plugins require, which another formula of its package lists.
	const required = formula.plugins
		.flatMap((plugin) => plugin.requires)
		.filter(
			(plugin) =>
				!Object.hasOwn(std, plugin.name) && !formula.plugins.includes(plugin),
		);
	try {
		const [entry] = formulaEntriesOf(
			{
				list: [
					formula,
					...(required.length === 0
						? []
						: [formulaOf("required", { plugins: [...new Set(required)] })]),
				] as readonly AnyFormula[],
			},
			{ export: "Formulas" },
		);
		return entry && saidIn(entry);
	} catch {
		return undefined;
	}
}

/** `entry` as text, but for where it is imported from. */
const saidIn = (entry: object): string => {
	const {
		module: _module,
		export: _export,
		package: _package,
		...said
	} = entry as Json;
	// a package may tell plugins an afora.json names that no formula uses
	const { useCasePlugins, gives } = said as {
		useCasePlugins?: readonly { name: string }[];
		gives?: { useCases?: Record<string, { plugin: string }> };
	};
	const used = new Set(
		Object.values(gives?.useCases ?? {}).map(({ plugin }) => plugin),
	);
	return textOf({
		...said,
		...(useCasePlugins === undefined
			? {}
			: {
					useCasePlugins: useCasePlugins.filter(({ name }) => used.has(name)),
				}),
	});
};

/** Whether a spec can list the formula of `descriptor`: a standard one, by itself and not by its name, or one of a package that says of itself what the package tells. */
function isListed(descriptor: ReturnType<typeof formulasOf>[number]): boolean {
	const { entries, formulas } = installedFormulas();
	const formula = formulaOfDescriptor(descriptor);
	if (isStdFormula(descriptor.name)) {
		return formula === formulas[descriptor.name];
	}
	const told = entries.get(descriptor.name);
	return (
		told !== undefined &&
		formula !== undefined &&
		saidBy(formula) === saidIn(told)
	);
}

/** The first formula of the entity `Entity` that a spec cannot list. */
export function ownFormulaOf(
	Entity: unknown,
): { readonly name: string; readonly namedAsStd: boolean } | undefined {
	const other = formulasOf(Entity).find((descriptor) => !isListed(descriptor));
	return other && { name: other.name, namedAsStd: isStdFormula(other.name) };
}

/** What `describe()` says of the formulas of an entity, as a spec lists them. */
export const describedFormulas = (
	described:
		| readonly Pick<
				FormulaDescriptor,
				"name" | "options" | "without" | (typeof AROUND_KEYS)[number]
		  >[]
		| undefined,
): { formulas?: unknown } =>
	canonicalFormulas(
		described?.map((descriptor) => ({
			use: descriptor.name,
			...structuredClone(descriptor.options),
			...(descriptor.without === undefined
				? {}
				: { without: [...descriptor.without] }),
			...aroundInSpec(descriptor),
		})),
	);

/**
 * `formula_not_served`: an entity whose formulas have use cases that no
 * resource of the spec serves. An entity with no command beside it, for
 * others to extend, has nothing to serve them.
 */
export function formulaWarningsOf(
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
): SpecIssue[] {
	if (!isObject(spec) || !isExpanded(spec)) return [];
	const scope = scopeOf(spec, extended, []);
	const commands = ownOf(scope, "command");
	const unchecked = expansions.get(spec)?.unchecked ?? [];
	if (commands.length === 0) return [...unchecked];
	const served = new Set(
		commands.flatMap(({ spec: { resources } }) =>
			Object.keys(isObject(resources) ? resources : {}).map(
				(name) => scope.decls.get(name)?.spec.entity,
			),
		),
	);
	const builder = new DeclarationBuilder(scope, (given) => {
		const own = written.get(given) ?? given;
		const listed = Array.isArray(own.formulas) ? own.formulas : [];
		return {
			spec: own,
			formulas: listed.flatMap((entry) => entryOf(entry, [], []) ?? []),
		};
	});
	const unserved = ownOf(scope, "entity").flatMap(
		({ name, spec: { formulas: list } }) => {
			if (!Array.isArray(list) || list.length === 0 || served.has(name)) {
				return [];
			}
			const operations = (
				formulaPlanOf(builder.declaration(name))?.parts ?? []
			).flatMap((part) => (part.kind === "useCase" ? [part.name] : []));
			return operations.length === 0
				? []
				: [
						issue(
							["entities", name, "formulas"],
							"formula_not_served",
							`No command serves ${operations.map((operation) => `"${operation}"`).join(", ")}, which the formulas of "${name}" give. Serve them with "resources" in a command: { "<repository of ${name}>": { "path": "/...", "actions": [], "access": { "${operations[0]}": { "scopes": ["..."] } } } }, or leave them out with "without".`,
						),
					];
		},
	);
	return [...unchecked, ...unserved];
}

/** What takes the place of a use case of a formula, or runs around it, for each operation of `spec`, complete, that has it. @experimental */
export function aroundUseCases(spec: object): readonly {
	readonly command: string;
	readonly operation: string;
	/** The name of the use case, which another command may have too. */
	readonly useCase: string;
	/** What it is, a line for each: `"replaced by ./publish.ts#MyPublish"`. */
	readonly lines: readonly string[];
	/** What lets more through there than the use case of the formula, or may. */
	readonly wider: readonly string[];
	readonly replaced: boolean;
}[] {
	return (expansionOf(spec)?.served ?? []).flatMap(
		({ command, operation, useCase, around }) =>
			around === undefined
				? []
				: [
						{
							command,
							operation,
							useCase,
							lines: aroundLines(around),
							wider: around.replace?.wider ?? [],
							replaced: around.replace !== undefined,
						},
					],
	);
}
