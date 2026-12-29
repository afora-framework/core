/**
 * What a change to a spec gives by formulas, before it is written (#687), and
 * where each part of an entity comes from, after. Every line is read from the
 * complete spec, the one the code is generated from, so that what is shown is
 * what `describe()` says once it is applied.
 */
import {
	knownRecordPlugins,
	recordPlugin,
	requiredPluginKeys,
} from "./catalog";
import { type CheckedSpec, checkSpec } from "./check";
import { type ApiChange, diffApi } from "./diff";
import { aroundAttention, aroundLines } from "./formula-around";
import { visible } from "./formula-data";
import {
	entityOfRepository,
	type GivenPart,
	givenPartsOf,
	routeText,
} from "./formula-parts";
import { expansionOf, type SilentUseCase } from "./formulas";

import { scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec, SpecIssue } from "./spec/types";

type Json = Record<string, unknown>;
type Extended = Readonly<Record<string, ResolvedSpec>>;

/** A part a formula gives, as a preview shows it. */
export interface PreviewPart {
	readonly kind: GivenPart["kind"];
	readonly name: string;
	/** What it is, in one line. */
	readonly detail: string;
	readonly route?: string;
	/** The declared access; `null` when nothing says who may call a use case. */
	readonly access?: unknown;
	/** The option of the formula it comes from. */
	readonly option?: string;
}

/** What one formula gives one entity. */
export interface FormulaPreview {
	readonly entity: string;
	readonly formula: string;
	readonly version: string;
	/** To read first: the operations anyone may call, those that give rights or write a value of their own, and those that need an access before anything is written. */
	readonly attention: readonly string[];
	readonly gives: readonly PreviewPart[];
	/** What it asks of the rows already stored, and what `migrate` does. */
	readonly rows: readonly string[];
}

/** What a change to a spec does by the formulas it adds or changes. */
export interface FormulasPreview {
	readonly formulas: readonly FormulaPreview[];
	/** What else changes in the API, as `afora diff` tells it. */
	readonly api: readonly ApiChange[];
	/** Why `api` says nothing: one of the two specs is not valid, so nothing was compared. */
	readonly notCompared?: string;
	/** What makes the spec invalid, but for the accesses that `attention` asks for. */
	readonly issues: readonly SpecIssue[];
	/** Whether the change can be written: no issue, and an access for every use case. */
	readonly valid: boolean;
}

const plain = (value: unknown): Json => (isObject(value) ? value : {});

const SILENT = { scopes: ["-"] };

/** `spec` with an access in the place of each that is missing, so that the rest of it can be read. */
function withAccess(spec: Json, silent: readonly SilentUseCase[]): Json {
	const next = structuredClone(spec);
	for (const { command, repository, part } of silent) {
		const resource = plain(
			plain(plain(plain(next.commands)[command]).resources)[repository],
		);
		resource.access = { ...plain(resource.access), [part]: SILENT };
	}
	return next;
}

/** Who may call, in words. */
function accessText(access: unknown): string {
	if (access === null) return "no access given";
	if (access === undefined)
		return "no access declared: nothing checks who calls it";
	const { public: open, ...asks } = plain(access);
	if (open === true) return "anyone may call it";
	const { scopes, ...more } = asks;
	return [
		"a signed in caller",
		...(Array.isArray(scopes) && scopes.length > 0
			? [`with the scopes ${scopes.join(", ")}`]
			: []),
		...(Object.keys(more).length > 0 ? [JSON.stringify(more)] : []),
	].join(" ");
}

/** When an event is raised, in words. */
const RAISED: Readonly<Record<string, string>> = {
	onCreate: "an event of each one created",
	onUpdate: "an event of each one changed",
	onDelete: "an event of each one deleted",
	onRestore: "an event of each one restored",
	emits: "an event its methods may raise",
};

/** The options that decide what a caller may do, or who one becomes, the first to read first. */
const OPENS = [
	"values",
	"set",
	"scopes",
	"scopesFrom",
	"roles",
	"role",
	"permissions",
	"claims",
	"takesTokenKeys",
	"token",
	"owner",
	"scope",
	"factors",
	"attempts",
	"limits",
];
/** Those that give a caller rights, wherever they are among the options. */
const GRANTS = OPENS.slice(OPENS.indexOf("scopes"), OPENS.indexOf("token"));
/** Those that write a value the caller does not choose. */
const SETS = ["values", "set"];

/** `value` with what opens something first, at any depth. */
function opensFirst(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(opensFirst);
	if (!isObject(value)) return value;
	const rank = (key: string) =>
		OPENS.includes(key) ? OPENS.indexOf(key) : OPENS.length;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([a], [b]) => rank(a) - rank(b))
			.map(([key, held]) => [key, opensFirst(held)]),
	);
}

/** `value` of an option in one line, what opens something first. */
const optionText = (value: Json): string =>
	Object.entries(plain(opensFirst(value)))
		.filter(([option]) => option !== "access")
		.map(([option, given]) => `${option} ${JSON.stringify(given)}`)
		.join(", ");

/** What makes the use case `part`, when its name does not say it, and its options. */
function madeLines({ name, by, value }: GivenPart): readonly string[] {
	const options = value === undefined ? "" : optionText(value);
	const made = by === undefined || by === name.split(".").at(-1);
	return made && options === ""
		? []
		: [
				[
					...(made ? [] : [`made by ${by}`]),
					...(options === "" ? [] : [`with ${options}`]),
				].join(" "),
			];
}

/** The options of `value` that give rights, by their path. */
function grantsIn(value: unknown, path = ""): readonly string[] {
	if (!isObject(value)) return [];
	return Object.entries(value).flatMap(([key, held]) => {
		const at = path === "" ? key : `${path}.${key}`;
		if (path === "" && SETS.includes(key)) return [];
		if (!GRANTS.includes(key)) return grantsIn(held, at);
		const none =
			held === false ||
			(typeof held === "object" && Object.keys(held ?? {}).length === 0);
		return none ? [] : [`${at} ${JSON.stringify(held)}`];
	});
}

/** What to read first of the options of the use case called by `at`. */
function optionAttention(at: string, value: Json = {}): readonly string[] {
	const granted = grantsIn(value);
	const written = SETS.flatMap((option) =>
		Object.entries(plain(value[option])).map(
			([key, held]) => `"${key}" ${JSON.stringify(held)}`,
		),
	);
	return [
		...(granted.length === 0
			? []
			: [`GRANTS: ${at} gives rights by ${granted.join(", ")}.`]),
		...(written.length === 0
			? []
			: [
					`SETS: ${at} writes ${written.join(", ")}, whatever the caller sends.`,
				]),
	];
}

function partText(
	part: GivenPart,
	needs: boolean,
	required: boolean,
): PreviewPart {
	const { kind, name, route, origin, value } = part;
	const access = needs ? null : part.access;
	const detail = (): string => {
		switch (kind) {
			case "useCase":
				return [
					part.unserved
						? "no command of this spec serves it"
						: `${route ?? "no route"}, ${accessText(access)}`,
					...madeLines(part),
					...aroundLines(part.around),
				].join("; ");
			case "operation":
				return `${route === undefined ? "" : `${route}, `}now with ${optionText(value ?? {}) || "its access"}; ${accessText(access)}`;
			case "key":
				return required ? "a required key" : "an optional key";
			case "event":
				return typeof value?.raised === "string"
					? (RAISED[value.raised] ?? "an event")
					: "the events of the formula";
			case "view":
				return "a view of the entity";
			default:
				return JSON.stringify(value);
		}
	};
	const called = (kind === "useCase" || kind === "operation") && !part.unserved;
	return {
		kind,
		name,
		detail: detail(),
		...(route === undefined ? {} : { route }),
		...(called && access !== undefined ? { access } : {}),
		...(origin.option === undefined ? {} : { option: origin.option }),
	};
}

/** The record plugins of the entity `name`, those of its formulas included. */
const pluginsOf = (checked: CheckedSpec, name: string): readonly string[] => {
	const { plugins } = plain(
		plain((checked.spec as unknown as Json).entities)[name],
	);
	return Array.isArray(plugins) ? plugins.map(String) : [];
};

/** The names of `keys`, in words. */
const keysText = (keys: readonly string[]): string =>
	keys.map((key) => `"${key}"`).join(", ");

/**
 * What rows of the entity `name` stored before the plugins `added` lack, and
 * what is left to do. The lock of the schema has the keys of the blueprint
 * alone, so `app.migrate` never adds the column of a plugin.
 */
function rowsOf(
	name: string,
	added: readonly string[],
	before: CheckedSpec,
	after: CheckedSpec,
): readonly string[] {
	const infos = knownRecordPlugins().filter((plugin) =>
		added.includes(plugin.name),
	);
	const keys = infos.flatMap((plugin) => plugin.keys);
	if (keys.length === 0) return [];
	const required = infos.flatMap((plugin) => requiredPluginKeys(plugin.name));
	const optional = keys.filter((key) => !required.includes(key));
	const unique = infos.flatMap((plugin) => plugin.unique);
	const versionOf = (checked: CheckedSpec): number => {
		const { schemaVersion } = plain(
			plain((checked.spec as unknown as Json).entities)[name],
		);
		return typeof schemaVersion === "number" ? schemaVersion : 1;
	};
	return [
		...(required.length === 0
			? []
			: versionOf(after) > versionOf(before)
				? [
						`${keysText(required)}: required. The new "upgrade" step of "${name}" must give a value to each row stored without; each read applies it, and app.migrate writes it.`,
					]
				: [
						`${keysText(required)}: required. A row stored without is no longer valid, and one such row fails a whole list. app.migrate gives no value: fill the rows before this version runs, or declare a "schemaVersion" and an "upgrade" step that does.`,
					]),
		...(optional.length === 0
			? []
			: [`${keysText(optional)}: optional. Rows stored without stay valid.`]),
		...(unique.length === 0
			? []
			: [`${keysText(unique)}: unique. No two rows may have the same value.`]),
		`In a database with columns, add ${keys.length === 1 ? "the column" : "the columns"} ${keysText(keys)} with a migration of your own first: app.migrate does not add the column of a plugin, and refuses a table that lacks it.`,
	];
}

/** The order of what to read first, by its first word. */
const FIRST = [
	"WIDER",
	"OPEN",
	"GRANTS",
	"SETS",
	"NO OWNER",
	"NEEDS",
	"REPLACED",
	"SENSITIVE",
	"NOT",
];

const formulaIn = (spec: Json, entity: string, formula: string): unknown => {
	const { formulas } = plain(plain(spec.entities)[entity]);
	return Array.isArray(formulas)
		? formulas.find(
				(entry) => entry === formula || plain(entry).use === formula,
			)
		: undefined;
};

/**
 * What the formulas that `after` adds to its own entities, or changes, give
 * them, compared with `before`: two specs as they are written. It never
 * throws for one that is not valid; `issues` then says why, and what could
 * be read is shown.
 */
export function previewFormulas(
	before: unknown,
	after: unknown,
	extended: { readonly before: Extended; readonly after: Extended },
	options: CodegenOptions = {},
): FormulasPreview {
	const old = checkSpec(before, extended.before, options);
	const written = plain(after);
	const given = checkSpec(after, extended.after, options);
	const silent = expansionOf(given.spec)?.silent ?? [];
	const next =
		silent.length === 0
			? given
			: checkSpec(withAccess(written, silent), extended.after, options);
	const complete = next.spec as unknown as Json;
	const served = expansionOf(next.spec)?.served ?? [];
	const needing = new Set(
		served
			.filter(({ command, repository, part }) =>
				silent.some(
					(each) =>
						each.command === command &&
						each.repository === repository &&
						each.part === part,
				),
			)
			.map(({ command, operation }) => `${command}.${operation}`),
	);
	const known = plain((old.spec as unknown as Json).entities);
	const stored = new Set(
		Object.keys(plain(complete.repositories))
			.map((name) => entityOfRepository(complete, name))
			// A new entity has no rows.
			.filter((entity) => Object.hasOwn(known, String(entity))),
	);

	const ownerless = new Set(
		next.notes
			.filter(({ code }) => code === "owner_not_declared")
			.map(({ path }) => path.at(-1)),
	);
	const unowned = new Set(
		served
			.filter(({ useCase }) => ownerless.has(useCase))
			.map(({ command, operation }) => `${command}.${operation}`),
	);

	const formulas: FormulaPreview[] = [];
	const told = new Set<string>();
	for (const [entity, plan] of expansionOf(next.spec)?.plans ?? []) {
		if (!Object.hasOwn(plain(written.entities), entity)) continue;
		const parts = givenPartsOf(next.spec, entity);
		for (const { name: formula, version } of plan.formulas) {
			const now = formulaIn(written, entity, formula);
			const was = formulaIn(plain(before), entity, formula);
			if (JSON.stringify(now) === JSON.stringify(was)) continue;
			told.add(`entities.${entity}`);
			told.add(`entities.${entity}.formulas.${formula}`);
			const own = parts.filter(({ origin }) => origin.formula === formula);
			const required = new Set(
				Object.keys(plan.plugins).flatMap(requiredPluginKeys),
			);
			const attention: string[] = [];
			for (const part of own) {
				const { kind, name, route, access, unserved, around } = part;
				if (kind !== "useCase" && kind !== "operation") continue;
				const at = `${route ?? "a call"} (${name})`;
				if (unserved) {
					attention.push(
						`NOT SERVED: no command of this spec serves "${name}". Add "resources" to one, or leave it out with "without". A spec that extends this one gets it with its own resource over "${entity}": run check on each.`,
					);
					continue;
				}
				if (kind === "useCase") told.add(name);
				attention.push(
					...aroundAttention(at, around),
					...optionAttention(at, part.value),
				);
				if (unowned.has(name)) {
					attention.push(
						`NO OWNER: ${at} lets any signed in caller reach the rows of another.`,
					);
				}
				if (needing.has(name)) {
					attention.push(
						`NEEDS AN ACCESS: ${at}. Say who may call it: nothing is written until then.`,
					);
				} else if (access === undefined) {
					attention.push(`OPEN: nothing checks who calls ${at}.`);
				} else if (plain(access).public === true) {
					attention.push(`OPEN: anyone may call ${at}.`);
				}
			}
			const rank = (line: string) =>
				FIRST.findIndex((word) => line.startsWith(word));
			formulas.push({
				entity,
				formula,
				version,
				attention: attention.sort((a, b) => rank(a) - rank(b)),
				gives: own.map((part) =>
					partText(part, needing.has(part.name), required.has(part.name)),
				),
				rows: stored.has(entity)
					? rowsOf(
							entity,
							Object.keys(plan.plugins).filter(
								(plugin) =>
									plan.plugins[plugin]?.formula === formula &&
									!pluginsOf(old, entity).includes(plugin),
							),
							old,
							next,
						)
					: [],
			});
		}
	}
	const invalid =
		old.issues.length > 0
			? "the spec is not valid as it was before"
			: next.issues.length > 0
				? "the spec is not valid with it"
				: undefined;
	return {
		formulas,
		...(formulas.length === 0 || invalid === undefined
			? {}
			: {
					notCompared: `What else changes in the API was not compared: ${invalid}.`,
				}),
		api:
			formulas.length === 0 || invalid !== undefined
				? []
				: diffApi(
						{ value: before, extended: extended.before },
						{ value: withAccess(written, silent), extended: extended.after },
						options,
					).changes.filter(({ name }) => !told.has(name)),
		issues: next.issues,
		valid: next.issues.length === 0 && silent.length === 0,
	};
}

/** The text of a preview: what to read first comes first. */
export function previewText({
	formulas,
	api,
	notCompared,
	issues,
}: FormulasPreview): string {
	const lines: string[] = [];
	for (const { attention } of formulas) {
		lines.push(...attention.map((line) => `! ${line}`));
	}
	for (const { effect, name, detail } of api) {
		if (effect === "weaker") lines.push(`! WEAKER: ${name}: ${detail}`);
	}
	if (lines.length > 0) lines.push("");
	for (const { entity, formula, version, gives, rows } of formulas) {
		lines.push(`${formula} ${version} gives "${entity}":`);
		for (const { kind, name, detail, option } of gives) {
			const word = kind === "useCase" ? "use case" : kind;
			lines.push(
				`  ${word.padEnd(12)} ${name}: ${detail}${option === undefined ? "" : ` (option "${option}")`}`,
			);
		}
		if (rows.length > 0) {
			lines.push("", "Rows already stored:", ...rows.map((row) => `  ${row}`));
		}
	}
	if (api.length > 0) {
		lines.push(
			"",
			"It also changes:",
			...api.map(
				({ effect, name, detail }) =>
					`  ${effect.padEnd(8)} ${name}: ${detail}`,
			),
		);
	}
	if (notCompared !== undefined) lines.push("", notCompared);
	if (issues.length > 0) {
		lines.push(
			"",
			"It is not valid:",
			...issues.map(
				({ path, code, message }) =>
					`  ${path.join(".") || "(root)"}: [${code}] ${message}`,
			),
		);
	}
	return `${lines.map(visible).join("\n")}\n`;
}

/** A part of an entity or of what serves it, and where it comes from. */
export interface ExplainedPart {
	readonly kind: GivenPart["kind"];
	readonly name: string;
	/** `"written here"`, `"the plugin ..."`, `"a resource"` or `"the formula ..."`. */
	readonly from: string;
	readonly detail?: string;
}

/**
 * Each part of the entity `name` of a spec and of what serves it, with where
 * it comes from; `undefined` when the spec has no such entity.
 */
export function explainEntity(
	checked: Pick<CheckedSpec, "spec" | "extended">,
	name: string,
): readonly ExplainedPart[] | undefined {
	const spec = checked.spec as unknown as Json;
	const scope = scopeOf(spec, checked.extended, []);
	const decl = scope.decls.get(name);
	if (decl?.kind !== "entity") return undefined;
	const here =
		decl.via === undefined ? "written here" : `written in ${decl.via}`;
	const parts = givenPartsOf(spec, name);
	const byFormula = ({ origin }: GivenPart): string =>
		`the formula ${origin.formula} ${origin.version}${origin.option === undefined ? "" : `, by its option "${origin.option}"`}`;
	const plugins = new Set(
		Array.isArray(decl.spec.plugins) ? (decl.spec.plugins as string[]) : [],
	);
	const keys = parts.filter(({ kind }) => kind === "key");
	const explained: ExplainedPart[] = [
		...Object.keys(plain(decl.spec.fields)).map(
			(key): ExplainedPart => ({ kind: "key", name: key, from: here }),
		),
		...[...plugins].flatMap((plugin) =>
			(recordPlugin(plugin)?.keys ?? [])
				.filter((key) => !keys.some((part) => part.name === key))
				.map(
					(key): ExplainedPart => ({
						kind: "key",
						name: key,
						from: `the plugin ${plugin}`,
					}),
				),
		),
		...keys.map(
			(part): ExplainedPart => ({
				kind: "key",
				name: part.name,
				from: byFormula(part),
			}),
		),
	];
	const repositories = [...scope.decls.values()].filter(
		(each) => each.kind === "repository" && each.spec.entity === name,
	);
	for (const repository of repositories) {
		for (const index of Object.keys(plain(repository.spec.indexes))) {
			const at = `${repository.name}.${index}`;
			if (parts.some((part) => part.kind === "index" && part.name === at)) {
				continue;
			}
			explained.push({ kind: "index", name: at, from: "written here" });
		}
	}
	const served = expansionOf(spec)?.served ?? [];
	const holders = new Set(repositories.map((repository) => repository.name));
	for (const command of scope.decls.values()) {
		if (command.kind !== "command") continue;
		for (const [operation, held] of Object.entries(
			plain(command.spec.useCases),
		)) {
			const useCase = scope.decls.get(String(held));
			if (useCase === undefined) continue;
			const { repository, dependencies } = useCase.spec;
			const reads = [repository, ...Object.values(plain(dependencies))].some(
				(each) => holders.has(String(each)),
			);
			if (!reads) continue;
			const at = `${command.name}.${operation}`;
			const given = parts.filter(
				(part) =>
					part.name === at &&
					(part.kind === "useCase" || part.kind === "operation"),
			);
			const made = given.find((part) => part.kind === "useCase");
			const byResource = served.some(
				(each) => each.command === command.name && each.operation === operation,
			);
			const added = given
				.filter((part) => part.kind === "operation")
				.map(
					(part) =>
						`${optionText(part.value ?? {}) || "its access"} from ${byFormula(part)}`,
				);
			explained.push({
				kind: made ? "useCase" : "operation",
				name: at,
				from: [
					made
						? byFormula(made)
						: byResource
							? "a resource"
							: useCase.via === undefined
								? "written here"
								: `written in ${useCase.via}`,
					...added,
				].join("; "),
				detail: [
					`${routeText(useCase.spec.route) ?? "no route"}, ${accessText(useCase.spec.access)}`,
					...(made === undefined ? [] : madeLines(made)),
					...aroundLines(made?.around),
					...(made?.around?.replace?.wider ?? []).map(
						(wider) => `wider than the part: ${wider}`,
					),
				].join("; "),
			});
		}
	}
	for (const part of parts) {
		if (part.kind === "key" || (part.route ?? part.access) !== undefined) {
			continue;
		}
		if (part.kind === "operation") continue;
		if (explained.some(({ name: known }) => known === part.name)) continue;
		explained.push({
			kind: part.kind,
			name: part.name,
			from: byFormula(part),
			...(part.unserved
				? {
						detail: [
							"no command of this spec serves it",
							...madeLines(part),
						].join("; "),
					}
				: {}),
		});
	}
	return explained;
}

/** The text of `afora explain`. */
export function explainText(
	name: string,
	parts: readonly ExplainedPart[],
): string {
	return `${[
		visible(`"${name}":`),
		...parts.map(({ kind, name: part, from, detail }) =>
			visible(
				`  ${(kind === "useCase" ? "use case" : kind).padEnd(12)} ${part}: ${from}${detail === undefined ? "" : ` (${detail})`}`,
			),
		),
	].join("\n")}\n`;
}
