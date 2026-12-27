/**
 * Compares the API of two versions of an application: two specs, or two
 * `app.describe()` outputs. Nothing that differs is left out: what cannot be
 * told to be stronger or weaker is reported as `unknown`, which a gate on
 * weaker access treats as weaker.
 */

import { completeSpec } from "./complete";
import { pipeIsCode, selectedBy } from "./derive";
import { encryptedKeysOf } from "./encrypted";
import { givenPartsOf } from "./formula-parts";
import { expansionOf, resourcesRead } from "./formulas";
import { fieldsOfDecl, flagOf } from "./graph";
import { type Field, parseFields } from "./model";
import { type Scope, scopeOf } from "./scope";
import type { CodegenOptions, ResolvedSpec } from "./spec/types";

/**
 * What a change does to who may do what: `weaker` lets more through,
 * `unknown` may, `stronger` lets less through and `neutral` is not about access.
 */
export type ApiChangeEffect = "weaker" | "unknown" | "stronger" | "neutral";

export interface ApiChange {
	readonly effect: ApiChangeEffect;
	readonly type: "added" | "removed" | "changed";
	/** What changed: an `operation`, an `output`, a `repository`, a `team`, a `field` or a `declaration`. */
	readonly subject:
		| "operation"
		| "output"
		| "repository"
		| "team"
		| "field"
		| "declaration";
	/** `"<Command>.<operation>"` for an operation, else its name or path. */
	readonly name: string;
	/** What changed, in one line. */
	readonly detail: string;
}

export interface ApiDiff {
	/** Weakest first, then by name. */
	readonly changes: readonly ApiChange[];
	/** What neither version shows, so nothing says whether it changed: code. */
	readonly notes: readonly string[];
}

/** One side of a comparison: a spec, completed with what it extends, or a `describe()` output. */
export interface ApiDiffSide {
	/** A spec (it has `version`) or a `describe()` output. */
	readonly value: unknown;
	/** The specs it extends, as `loadSpec` gives them. */
	readonly extended?: Readonly<Record<string, ResolvedSpec>>;
	/** The catalogs this side is read with, when they are not those of the other: the formulas of another version. */
	readonly options?: CodegenOptions;
}

type Data = Readonly<Record<string, unknown>>;
type Report = (
	effect: ApiChangeEffect,
	type: ApiChange["type"],
	subject: ApiChange["subject"],
	name: string,
	detail: string,
) => void;

const isData = (value: unknown): value is Data =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const data = (value: unknown): Data => (isData(value) ? value : {});

const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

/** JSON with sorted keys, so that the order they were written in is no change. */
const text = (value: unknown): string =>
	JSON.stringify(value, (_, item) =>
		isData(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, item[key]]),
				)
			: item,
	) ?? "undefined";

const same = (before: unknown, after: unknown): boolean =>
	text(before) === text(after);

const keysOf = (before: Data, after: Data): readonly string[] =>
	[...new Set([...Object.keys(before), ...Object.keys(after)])].sort();

interface Operation {
	readonly useCase: Data;
	readonly name: string;
	readonly outputs: readonly string[];
	/** The tags of its command and of its use case. */
	readonly tags?: readonly string[];
	/** A stage of an output that serves it is code, which may choose by tag. */
	readonly coded?: boolean;
	/** What its entry in the command says besides the use case. */
	readonly entry?: Data;
}

interface Model {
	readonly kind: "spec" | "description";
	/** The declarations of a spec, by name. */
	readonly scope?: Scope;
	/** The `formulas` each entity was written with. */
	readonly formulas: Data;
	/** What those formulas gave. */
	readonly given: GivenByFormulas;
	/** Whether each resource was read, so that its operations say all of it. */
	readonly served: boolean;
	readonly root: Data;
	readonly operations: ReadonlyMap<string, Operation>;
}

/** The sections of a spec and of what it extends, its own declarations over those. */
function merged(spec: Data, extended: ApiDiffSide["extended"]): Data {
	const result: Record<string, unknown> = {};
	const add = (part: Data) => {
		for (const [key, value] of Object.entries(part)) {
			result[key] =
				isData(value) && isData(result[key])
					? { ...(result[key] as Data), ...value }
					: value;
		}
	};
	const walk = (resolved: ApiDiffSide["extended"]) => {
		for (const item of Object.values(resolved ?? {})) {
			walk(item.extends);
			add(item.spec as unknown as Data);
		}
	};
	walk(extended);
	add(spec);
	// Where the files are written and read from is no part of the API.
	for (const key of ["extends", "$schema", "output"]) delete result[key];
	return result;
}

function modelOf(side: ApiDiffSide, options: CodegenOptions): Model {
	if (!isData(side.value)) {
		throw new TypeError("expected a spec or a describe() output, an object");
	}
	let root: Data = side.value;
	/** The spec and each it extends, at any depth, complete. */
	const complete: object[] = [];
	const kind = "version" in root ? "spec" : "description";
	if (kind === "spec") {
		const { spec, extended } = completeSpec(root, side.extended, options);
		complete.push(spec as object, ...specsIn(extended));
		root = merged(spec as unknown as Data, extended);
	} else if (!isData(root.useCases) || !isData(root.commands)) {
		throw new TypeError(
			'expected a spec (with "version") or a describe() output (with "useCases" and "commands")',
		);
	}
	const written =
		kind === "spec" ? merged(side.value, side.extended) : (side.value as Data);
	const formulas = Object.fromEntries(
		Object.entries(data(written.entities)).flatMap(([name, entity]) =>
			data(entity).formulas === undefined
				? []
				: [[name, data(entity).formulas]],
		),
	);
	const useCases = data(root.useCases);
	const held = new Set<string>();
	const operations = new Map<string, Operation>();
	const tagsOf = (value: unknown) => list(data(value).tags) as string[];
	// The outputs whose commands hold the operation and whose `select` keeps it.
	const outputsOf = (
		command: string,
		id: string,
		tags: readonly string[],
	): readonly string[] =>
		Object.entries(data(root.outputs))
			.filter(([, output]) => {
				if (!list(data(output).commands).includes(command)) return false;
				const pipe = list(data(output).pipe).map((stage) =>
					kind === "spec" ? stage : writtenStage(data(stage)),
				);
				const kept = selectedBy(pipe, [{ id, tags }], true);
				return kept === undefined || kept.length > 0;
			})
			.map(([name]) => name)
			.sort();
	for (const [command, declared] of Object.entries(data(root.commands))) {
		const entries =
			kind === "spec" ? data(declared).useCases : data(declared).operations;
		for (const [operation, value] of Object.entries(data(entries))) {
			const name = String(kind === "spec" ? value : data(value).ref);
			held.add(name);
			const id = `${command}.${operation}`;
			const useCase = data(useCases[name]);
			const tags = [...tagsOf(declared), ...tagsOf(useCase)].sort();
			const outputs = outputsOf(command, id, tags);
			const coded = outputs.some((output) =>
				pipeIsCode(
					list(data(data(root.outputs)[output]).pipe).map((stage) =>
						kind === "spec" ? stage : writtenStage(data(stage)),
					),
				),
			);
			const entry = without(value, "ref");
			operations.set(id, { name, useCase, outputs, tags, coded, entry });
		}
	}
	// What no command serves still runs, for a job, a subscription or another use case.
	for (const [name, useCase] of Object.entries(useCases)) {
		if (!held.has(name)) {
			operations.set(name, { name, useCase: data(useCase), outputs: [] });
		}
	}
	const scope = kind === "spec" ? scopeOf({ ...root }, {}, []) : undefined;
	return {
		kind,
		root,
		operations,
		formulas,
		served: complete.every(resourcesRead),
		given: kind === "spec" ? givenInSpec(complete) : givenInDescription(root),
		...(scope ? { scope } : {}),
	};
}

/** What the formula `formula` of `entity` gave, by `"<Entity>.<formula>"`. */
class GivenByFormulas {
	/** The names of its keys and of its operations. */
	readonly parts = new Map<string, Set<string>>();
	/** The record plugins formulas gave each entity, with the formula of each. */
	readonly plugins = new Map<string, Map<string, string>>();

	part(entity: string, formula: unknown, name: string): void {
		const at = `${entity}.${String(formula)}`;
		this.parts.set(at, (this.parts.get(at) ?? new Set()).add(name));
	}

	plugin(entity: string, name: string, formula: unknown): void {
		const held = this.plugins.get(entity) ?? new Map<string, string>();
		this.plugins.set(entity, held.set(name, String(formula)));
	}
}

function givenInSpec(complete: readonly object[]): GivenByFormulas {
	const given = new GivenByFormulas();
	for (const spec of complete) {
		for (const [entity, plan] of expansionOf(spec)?.plans ?? []) {
			for (const [plugin, origin] of Object.entries(plan.plugins)) {
				given.plugin(entity, plugin, origin.formula);
			}
			for (const { name, origin } of givenPartsOf(spec, entity)) {
				given.part(entity, origin.formula, name);
			}
		}
	}
	return given;
}

/** The specs `extended` holds, at any depth. */
const specsIn = (extended: ApiDiffSide["extended"]): readonly object[] =>
	Object.values(extended ?? {}).flatMap((item) => [
		item.spec as object,
		...specsIn(item.extends),
	]);

function givenInDescription(root: Data): GivenByFormulas {
	const given = new GivenByFormulas();
	for (const [entity, declared] of Object.entries(data(root.entities))) {
		for (const plugin of list(data(declared).plugins)) {
			const { name, origin, keys } = data(plugin);
			if (origin === undefined) continue;
			given.plugin(entity, String(name), data(origin).formula);
			for (const key of list(keys)) {
				given.part(entity, data(origin).formula, String(key));
			}
		}
	}
	for (const [command, declared] of Object.entries(data(root.commands))) {
		for (const [operation, held] of Object.entries(
			data(data(declared).operations),
		)) {
			const { origin, generic } = data(
				data(root.useCases)[String(data(held).ref)],
			);
			if (origin === undefined) continue;
			const { entity } = data(
				data(root.repositories)[String(data(generic).repository)],
			);
			given.part(
				String(entity),
				data(origin).formula,
				`${command}.${operation}`,
			);
		}
	}
	return given;
}

/** The name of an entry of `formulas`, in a spec or in `describe()`. */
const formulaName = (entry: unknown): string =>
	String(data(entry).use ?? data(entry).name ?? entry);

/**
 * An entity without its formulas and the record plugins of those `other` does
 * not have, which are told with the formula. One that both have may give a
 * plugin that is not the same, so that is left to compare.
 */
function withoutFormulas(
	model: Model,
	other: Model,
	name: string,
	entity: unknown,
): unknown {
	if (!isData(entity)) return entity;
	const { formulas: _, plugins, ...rest } = entity;
	const given = model.given.plugins.get(name);
	const kept = list(other.formulas[name]).map(formulaName);
	const own = list(plugins).filter((plugin) => {
		const formula = given?.get(String(data(plugin).name ?? plugin));
		return formula === undefined || kept.includes(formula);
	});
	return own.length === 0 ? rest : { ...rest, plugins: own };
}

/** A stage of `describe()` as a spec writes it, for `selectedBy`. */
const writtenStage = (stage: Data): Data =>
	stage.kind === "sink"
		? { sink: stage.name }
		: { transform: stage.name, options: stage.options };

/** `value` without `keys`, which a rule of its own has looked at. */
const without = (value: unknown, ...keys: readonly string[]): Data =>
	Object.fromEntries(
		Object.entries(data(value)).filter(([key]) => !keys.includes(key)),
	);

/** Runs `compare`, and gives the effects of what it reported. */
function said(
	report: Report,
	compare: (report: Report) => void,
): readonly ApiChangeEffect[] {
	const effects: ApiChangeEffect[] = [];
	compare((...change) => {
		effects.push(change[0]);
		report(...change);
	});
	return effects;
}

// ----------------------------------------------------- what a response shows

/** The keys of a declaration that are masked, by their option or their type. */
function maskedKeys(model: Model, name: string): ReadonlySet<string> {
	const found = new Set<string>();
	const declared = (section: string) => data(data(model.root[section])[name]);
	for (const section of ["entities", "records", "blueprints"]) {
		const item = declared(section);
		for (const key of [
			...list(data(item.options).sensitive ?? item.sensitive),
			...encryptedKeysOf(item),
		]) {
			found.add(String(key));
		}
		if (model.kind === "description") {
			for (const [key, field] of Object.entries(data(item.fields))) {
				if (data(field).sensitive === true) found.add(key);
			}
		}
	}
	const scope = model.scope;
	const decl = scope?.decls.get(name);
	if (scope && decl) {
		for (const [key, field] of Object.entries(fieldsOfDecl(decl) ?? {})) {
			if (flagOf(field, "sensitive", scope)) found.add(key);
		}
	}
	return found;
}

/** The paths a caller sees, each with what holds it and what it is. */
type Shown = Map<string, string>;

/** Adds the paths `field` of a spec shows to a caller. */
function shownInSpec(
	model: Model,
	field: Field,
	path: string,
	found: Shown,
	seen: ReadonlySet<string>,
	holder = "",
) {
	const scope = model.scope as Scope;
	if (flagOf(field, "sensitive", scope)) return;
	const shape = field.list ? `${holder}[]` : holder;
	const inside = (fields: Readonly<Record<string, Field>>, name?: string) => {
		const masked = name ? maskedKeys(model, name) : new Set<string>();
		for (const [key, item] of Object.entries(fields)) {
			if (masked.has(key)) continue;
			shownInSpec(
				model,
				item,
				path ? `${path}.${key}` : key,
				found,
				name ? new Set([...seen, name]) : seen,
				shape,
			);
		}
	};
	if (field.kind === "inline") {
		inside(field.fields);
		return;
	}
	if (field.kind === "type") {
		const decl = scope.decls.get(field.type);
		const fields = decl && fieldsOfDecl(decl);
		if (fields && !seen.has(field.type)) {
			inside(fields, field.type);
			return;
		}
		const { kind: _, type, list: __, optional, ...extra } = field;
		const rest = { ...extra, ...(optional ? { optional } : {}) };
		const more = Object.keys(rest).length > 0 ? ` ${text(rest)}` : "";
		found.set(path, `${shape} ${type}${more}`.trim());
		return;
	}
	const { list: __, optional, ...what } = data(field);
	const all = optional === true ? { ...what, optional } : what;
	found.set(path, `${shape} ${text(all)}`.trim());
}

/** Adds the paths a field of `describe()` shows to a caller. */
function shownInDescription(
	model: Model,
	field: Data,
	path: string,
	found: Shown,
	seen: ReadonlySet<string>,
	holder = "",
) {
	if (field.sensitive === true) return;
	const shape = field.kind === "list" ? `${holder}[]` : holder;
	const ref = typeof field.ref === "string" ? field.ref : undefined;
	const target =
		ref === undefined
			? undefined
			: ["entities", "records", "blueprints"]
					.map((section) => data(model.root[section])[ref])
					.find(isData);
	const fields = isData(field.fields)
		? field.fields
		: ref !== undefined && !seen.has(ref)
			? data(target).fields
			: undefined;
	if (isData(fields)) {
		const masked = ref ? maskedKeys(model, ref) : new Set<string>();
		for (const [key, item] of Object.entries(fields)) {
			if (masked.has(key)) continue;
			shownInDescription(
				model,
				data(item),
				path ? `${path}.${key}` : key,
				found,
				ref ? new Set([...seen, ref]) : seen,
				shape,
			);
		}
		return;
	}
	if (isData(field.item)) {
		shownInDescription(model, field.item, path, found, seen, shape);
		return;
	}
	const { optional, ...what } = field;
	const rest = {
		...without(what, "kind", "name", "schema", "description", "examples"),
		...(optional === true ? { optional } : {}),
		...(isData(what.schema)
			? { schema: without(what.schema, "title", "description", "examples") }
			: what.schema === undefined
				? {}
				: { schema: what.schema }),
	};
	const more = Object.keys(rest).length > 0 ? ` ${text(rest)}` : "";
	const leaf =
		field.kind === "property" ? `${String(field.name)}${more}` : text(field);
	found.set(path, `${shape} ${leaf}`.trim());
}

/** The paths of the response of a use case that a caller sees, masked ones left out. */
function shownBy(model: Model, useCase: Data): Shown {
	const found: Shown = new Map();
	if (model.kind === "description") {
		for (const [key, field] of Object.entries(data(useCase.response))) {
			shownInDescription(model, data(field), key, found, new Set());
		}
		if (isData(useCase.responseList)) {
			shownInDescription(model, useCase.responseList, "", found, new Set());
		}
		return found;
	}
	const parsed = (value: unknown) =>
		parseFields({ response: value }, [], [])?.response;
	const entity =
		typeof useCase.generic === "string"
			? data(data(model.root.repositories)[String(useCase.repository)]).entity
			: undefined;
	const response = data(useCase.response);
	const fields = isData(response.fields)
		? parseFields(response.fields, [], [])
		: undefined;
	if (fields) {
		for (const [key, field] of Object.entries(fields)) {
			shownInSpec(model, field, key, found, new Set());
		}
		return found;
	}
	const whole = entity ?? useCase.response;
	const field = whole === undefined ? undefined : parsed(whole);
	if (field) shownInSpec(model, field, "", found, new Set());
	else if (whole !== undefined) found.set("", text(whole));
	return found;
}

// ------------------------------------------------------------------- access

const accessKind = (access: unknown): "undeclared" | "public" | "restricted" =>
	!isData(access)
		? "undeclared"
		: access.public === true
			? "public"
			: "restricted";

function accessSummary(access: unknown): string {
	const kind = accessKind(access);
	return kind === "restricted" ? `restricted ${text(access)}` : kind;
}

function compareAccess(
	name: string,
	before: unknown,
	after: unknown,
	report: Report,
) {
	if (same(before, after)) return;
	const effects = said(report, (to) => rankAccess(name, before, after, to));
	// What no rule read is still a change of who may call.
	if (effects.length === 0) {
		report(
			"unknown",
			"changed",
			"operation",
			name,
			`access: ${accessSummary(before)} -> ${accessSummary(after)}`,
		);
	}
}

function rankAccess(
	name: string,
	before: unknown,
	after: unknown,
	report: Report,
) {
	const say = (effect: ApiChangeEffect, detail: string) =>
		report(effect, "changed", "operation", name, detail);
	const from = accessKind(before);
	const to = accessKind(after);
	if (from !== "restricted" || to !== "restricted") {
		const effect =
			from === "restricted"
				? "weaker"
				: to === "restricted"
					? "stronger"
					: "unknown";
		say(effect, `access: ${accessSummary(before)} -> ${accessSummary(after)}`);
		return;
	}
	const old = data(before);
	const next = data(after);
	const scopes = list(old.scopes);
	const nextScopes = list(next.scopes);
	for (const scope of scopes) {
		if (!nextScopes.includes(scope))
			say("weaker", `access lost the scope ${text(scope)}`);
	}
	for (const scope of nextScopes) {
		if (!scopes.includes(scope))
			say("stronger", `access requires the scope ${text(scope)}`);
	}
	requirement("the owner requirement", old.owner, next.owner, say);
	requirement(
		"the verified email requirement",
		old.verified,
		next.verified,
		say,
	);
	const context = data(old.context);
	const nextContext = data(next.context);
	for (const key of keysOf(context, nextContext)) {
		requirement(
			`the context key "${key}"`,
			context[key],
			nextContext[key],
			// A key asked for is not always a restriction: it may carry who calls.
			(effect, detail) =>
				say(effect === "stronger" ? "unknown" : effect, detail),
		);
	}
	// A tenant also lets scopes held in it alone count: adding one is not a restriction.
	if (!same(old.tenant, next.tenant)) {
		say(
			next.tenant === undefined ? "weaker" : "unknown",
			next.tenant === undefined
				? "access lost its tenant"
				: `access tenant: ${text(old.tenant)} -> ${text(next.tenant)}`,
		);
	}
	const known = ["scopes", "owner", "context", "tenant", "verified"];
	for (const key of keysOf(old, next)) {
		if (!known.includes(key) && !same(old[key], next[key])) {
			say(
				"unknown",
				`access "${key}": ${text(old[key])} -> ${text(next[key])}`,
			);
		}
	}
}

/** Something that restricts while it is there. */
function requirement(
	what: string,
	before: unknown,
	after: unknown,
	say: (effect: ApiChangeEffect, detail: string) => void,
) {
	if (same(before, after)) return;
	if (after === undefined) say("weaker", `lost ${what} ${text(before)}`);
	else if (before === undefined)
		say("stronger", `gained ${what} ${text(after)}`);
	else say("unknown", `${what}: ${text(before)} -> ${text(after)}`);
}

// ------------------------------------------------------------------- limits

const UNITS: Data = {
	milliseconds: 0.001,
	seconds: 1,
	minutes: 60,
	hours: 3600,
	days: 86_400,
	weeks: 604_800,
};

function secondsOf(window: unknown): number {
	return Object.entries(data(window)).reduce(
		(total, [unit, amount]) =>
			total + Number(amount) * Number(UNITS[unit] ?? Number.NaN),
		0,
	);
}

function compareLimits(
	name: string,
	before: unknown,
	after: unknown,
	report: Report,
) {
	const say = (effect: ApiChangeEffect, detail: string) =>
		report(effect, "changed", "operation", name, detail);
	// Two limits may count the same thing over different windows.
	const rest = list(after).map(data);
	const unmatched = list(before)
		.map(data)
		.filter((limit) => {
			const at = rest.findIndex((other) => same(limit, other));
			if (at >= 0) rest.splice(at, 1);
			return at < 0;
		});
	const old = [...unmatched];
	const pair = (matches: (a: Data, b: Data) => boolean) => {
		for (const limit of [...old]) {
			const found = rest.filter((other) => matches(limit, other));
			const rivals = old.filter((other) => matches(other, found[0] ?? {}));
			if (found.length !== 1 || rivals.length !== 1) continue;
			const other = found[0] as Data;
			old.splice(old.indexOf(limit), 1);
			rest.splice(rest.indexOf(other), 1);
			if (
				!same(without(limit, "max", "window"), without(other, "max", "window"))
			) {
				say("unknown", `limit: ${text(limit)} -> ${text(other)}`);
			}
			const max = Number(other.max) - Number(limit.max);
			const window = secondsOf(other.window) - secondsOf(limit.window);
			const effect =
				max >= 0 && window <= 0 && (max > 0 || window < 0)
					? "weaker"
					: max <= 0 && window >= 0 && (max < 0 || window > 0)
						? "stronger"
						: "unknown";
			say(
				effect,
				`limit per ${text(limit.per)}: ${text(limit)} -> ${text(other)}`,
			);
		}
	};
	pair((a, b) => same(a.per, b.per) && same(a.window, b.window));
	pair((a, b) => same(a.per, b.per) && list(before).length === 1);
	for (const limit of old) {
		const others = rest.some((other) => same(other.per, limit.per));
		say(
			others ? "unknown" : "weaker",
			`lost the limit per ${text(limit.per)} ${text(limit)}`,
		);
	}
	for (const limit of rest) {
		say("stronger", `gained a limit per ${text(limit.per)} ${text(limit)}`);
	}
}

// ------------------------------------------------- generic options and steps

/** Options of a standard use case that say nothing about who may do what. */
const PLAIN_OPTIONS = ["errors", "throws"];
/** What `list` gives at most when the option `maxLimit` is not set. */
const MAX_LIMIT = 100;
/** Those `describe()` repeats from the use case, compared there. */
const REPEATED_OPTIONS = [
	"access",
	"limits",
	"route",
	"description",
	"tags",
	"deprecated",
	"idempotent",
];
/** Those that restrict while they are there. */
const RESTRICTIONS = ["owner", "verified", "attempts", "sessions", "team"];

function compareOptions(
	name: string,
	before: Data,
	after: Data,
	/** The two use cases: what `describe()` repeats of them is compared there. */
	useCases: readonly [Data, Data],
	report: Report,
) {
	const say = (effect: ApiChangeEffect, detail: string) =>
		report(effect, "changed", "operation", name, detail);
	for (const key of keysOf(before, after)) {
		const old = before[key];
		const next = after[key];
		const repeated =
			REPEATED_OPTIONS.includes(key) &&
			same(old, useCases[0][key]) &&
			same(next, useCases[1][key]);
		if (same(old, next) || repeated) continue;
		if (key === "maxLimit") {
			const more = Number(next ?? MAX_LIMIT) > Number(old ?? MAX_LIMIT);
			say(
				more ? "unknown" : "stronger",
				`option "maxLimit": ${text(old)} -> ${text(next)}`,
			);
		} else if (RESTRICTIONS.includes(key))
			requirement(`the option "${key}"`, old, next, say);
		else {
			const effect = PLAIN_OPTIONS.includes(key)
				? "neutral"
				: key === "takesTokenKeys" && next === true
					? "weaker"
					: "unknown";
			say(effect, `option "${key}": ${text(old)} -> ${text(next)}`);
		}
	}
}

/** A step that may refuse a call, or that reads who calls. */
const guards = (step: unknown): boolean =>
	/"(ensure|check|when|lock)"|context|principal|subject/i.test(text(step));

/** The keys of the steps that only check or compute. */
const HARMLESS: Readonly<Record<string, readonly string[]>> = {
	ensure: ["ensure", "value", "other", "error", "details", "when"],
	build: ["build", "values", "as", "when"],
};

/**
 * A step that only checks or computes: it reads, writes and returns nothing,
 * and gives no name that `before` already has.
 */
const isHarmless = (step: unknown, before: readonly unknown[]): boolean => {
	const known = Object.entries(HARMLESS).find(([kind]) => kind in data(step));
	const { as } = data(step);
	return (
		known !== undefined &&
		Object.keys(data(step)).every((key) => known[1].includes(key)) &&
		(as === undefined || !text(before).includes(`"as":${text(as)}`))
	);
};

/**
 * Every step of `before` is in `after`, in order, and what is new comes after
 * the last guard and only checks or computes. A `return` may give less.
 */
function stepsKept(
	before: readonly unknown[],
	after: readonly unknown[],
): boolean {
	// A `return` with no condition that gives fewer keys, each as before, is the
	// step kept. With `when`, giving less may change what a later step does.
	const keeps = (old: unknown, next: unknown) => {
		if (same(old, next)) return true;
		const from = data(old).return;
		const to = data(next).return;
		return (
			!("when" in data(old)) &&
			same(without(old, "return"), without(next, "return")) &&
			isData(from) &&
			isData(to) &&
			Object.entries(to).every(([key, value]) => same(from[key], value))
		);
	};
	const lastGuard = before.findLastIndex(guards);
	let kept = 0;
	for (const step of after) {
		if (kept < before.length && keeps(before[kept], step)) kept++;
		else if (!isHarmless(step, before) || kept <= lastGuard) return false;
	}
	return kept === before.length;
}

const isOpaque = (implementation: unknown): boolean =>
	isData(implementation) &&
	(implementation.kind === "opaque" || "import" in implementation);

function compareImplementation(
	name: string,
	before: unknown,
	after: unknown,
	report: Report,
) {
	if (same(before, after)) return;
	const old = data(before).steps;
	const next = data(after).steps;
	const comparable = Array.isArray(old) && Array.isArray(next);
	const kept =
		comparable &&
		same(without(before, "steps"), without(after, "steps")) &&
		stepsKept(old, next);
	report(
		kept ? "neutral" : "unknown",
		"changed",
		"operation",
		name,
		kept
			? "implementation changed: checks added after those there were, or less returned"
			: comparable
				? "a step changed, was removed, or one that reads, writes or returns was added"
				: "implementation changed, and what it checks cannot be compared",
	);
}

// --------------------------------------------------------------- operations

/** Keys of a use case compared by their own rule. */
const COMPARED = [
	"access",
	"limits",
	"implementation",
	"generic",
	"dependencies",
	"response",
	"responseList",
];
/**
 * Keys that cannot open anything: what describes, and the errors it may throw.
 * `response` is compared by what it shows.
 */
const PLAIN = ["description", "tags", "deprecated", "errors"];

/** Whether `after` is `before` with keys removed, at any depth. */
const onlyRemoved = (before: unknown, after: unknown): boolean =>
	same(before, after) ||
	(isData(before) &&
		isData(after) &&
		Object.entries(after).every(
			([key, value]) => key in before && onlyRemoved(before[key], value),
		));

/** A response that differs, of which no rule said more than that it lost a field. */
function compareResponse(
	name: string,
	before: Data,
	after: Data,
	effects: readonly ApiChangeEffect[],
	report: Report,
) {
	const of = ({ response, responseList }: Data) => ({
		response,
		responseList,
	});
	const [a, b] = [of(before), of(after)];
	if (same(a, b) || effects.some((effect) => effect !== "neutral")) return;
	if (effects.length > 0 && onlyRemoved(a, b)) return;
	report("unknown", "changed", "operation", name, "the response changed");
}

function compareShown(
	name: string,
	before: Shown,
	after: Shown,
	masked: ReadonlySet<string>,
	report: Report,
) {
	if ([...before.keys()].some((path) => !after.has(path))) {
		report(
			"neutral",
			"changed",
			"operation",
			name,
			"the response lost a field",
		);
	}
	for (const [path, shape] of after) {
		const old = before.get(path);
		if (old !== undefined) {
			if (old !== shape) {
				report(
					"unknown",
					"changed",
					"operation",
					name,
					`the shape of "${path || "the response"}" changed: ${old} -> ${shape}`,
				);
			}
			continue;
		}
		const lost = masked.has(path.split(".").at(-1) ?? path);
		report(
			lost ? "weaker" : "unknown",
			"changed",
			"operation",
			name,
			lost
				? `the response shows "${path}", masked before`
				: `the response gained "${path || "a value"}"`,
		);
	}
}

/** The keys masked by any declaration of a model. */
function everyMasked(model: Model): ReadonlySet<string> {
	const found = new Set<string>();
	for (const section of ["entities", "records", "blueprints"]) {
		for (const name of Object.keys(data(model.root[section]))) {
			for (const key of maskedKeys(model, name)) found.add(key);
		}
	}
	return found;
}

function compareOperation(
	name: string,
	before: Operation,
	after: Operation,
	report: Report,
) {
	const old = before.useCase;
	const next = after.useCase;
	compareAccess(name, old.access, next.access, report);
	if ((before.coded || after.coded) && !same(before.tags, after.tags)) {
		report(
			"unknown",
			"changed",
			"operation",
			name,
			"its tags changed, and a stage of an output that serves it is code",
		);
	}
	compareLimits(name, old.limits, next.limits, report);
	const say = (effect: ApiChangeEffect, detail: string) =>
		report(effect, "changed", "operation", name, detail);
	// A spec writes `generic` and `options`; `describe()` puts both under `generic`.
	const generic = (useCase: Data) =>
		isData(useCase.generic)
			? {
					name: useCase.generic.name,
					repository: useCase.generic.repository,
					options: data(useCase.generic.options),
				}
			: {
					name: useCase.generic,
					repository: useCase.repository,
					options: data(useCase.options),
				};
	const a = generic(old);
	const b = generic(next);
	if (a.name !== b.name || a.repository !== b.repository) {
		say(
			"unknown",
			`made by ${text(a.name ?? "hand")} over ${text(a.repository)} -> ${text(b.name ?? "hand")} over ${text(b.repository)}`,
		);
	}
	compareOptions(name, a.options, b.options, [old, next], report);
	const { name: _, repository: __, options: ___, ...more } = data(old.generic);
	const {
		name: ____,
		repository: _____,
		options: ______,
		...others
	} = data(next.generic);
	if (a.name === b.name && !same(more, others)) {
		say(
			"unknown",
			`the standard use case changed: ${text(more)} -> ${text(others)}`,
		);
	}
	compareImplementation(name, old.implementation, next.implementation, report);
	const dependencies = data(old.dependencies);
	const nextDependencies = data(next.dependencies);
	for (const key of keysOf(dependencies, nextDependencies)) {
		if (same(dependencies[key], nextDependencies[key])) continue;
		say(
			"unknown",
			`dependency "${key}": ${text(dependencies[key])} -> ${text(nextDependencies[key])}`,
		);
	}
	for (const key of keysOf(old, next)) {
		if (COMPARED.includes(key) || same(old[key], next[key])) continue;
		// In a spec, `repository` and `options` belong to `generic`, compared above.
		const ofGeneric =
			(key === "repository" || key === "options") &&
			!isData(old.generic) &&
			!isData(next.generic);
		// The name `describe()` repeats from the one it is held under.
		const identity =
			key === "name" && old.name === before.name && next.name === after.name;
		if (ofGeneric || identity) continue;
		say(PLAIN.includes(key) ? "neutral" : "unknown", `${key} changed`);
	}
	if (!same(data(before.entry), data(after.entry))) {
		say("unknown", "its entry in the command changed");
	}
	if (before.name !== after.name) {
		say("unknown", `served by ${after.name}, not ${before.name}`);
	}
	for (const output of after.outputs) {
		if (before.outputs.includes(output)) continue;
		say(
			accessKind(next.access) === "undeclared" ? "weaker" : "unknown",
			`now served by ${output} (access ${accessKind(next.access)})`,
		);
	}
	for (const output of before.outputs) {
		if (!after.outputs.includes(output))
			say("neutral", `no longer served by ${output}`);
	}
}

/** What says that two operations are one that was renamed, the surest first. */
const SAME_AS: readonly ((operation: Operation) => string | undefined)[] = [
	({ name }) => name,
	({ useCase }) => {
		const route = data(useCase.route);
		return route.path === undefined
			? undefined
			: `${text(route.method)} ${text(route.path)}`;
	},
	({ useCase }) => {
		const generic = data(useCase.generic);
		const name = generic.name ?? useCase.generic;
		return name === undefined
			? undefined
			: `${text(name)} ${text(generic.repository ?? useCase.repository)}`;
	},
];

function compareOperations(before: Model, after: Model, report: Report) {
	const masked = everyMasked(before);
	const both = (name: string, old: Operation, next: Operation) => {
		compareOperation(name, old, next, report);
		const effects = said(report, (to) =>
			compareShown(
				name,
				shownBy(before, old.useCase),
				shownBy(after, next.useCase),
				masked,
				to,
			),
		);
		compareResponse(name, old.useCase, next.useCase, effects, report);
	};
	const removed = new Map(before.operations);
	const added = new Map<string, Operation>();
	for (const [name, next] of after.operations) {
		const old = removed.get(name);
		if (old) {
			removed.delete(name);
			both(name, old, next);
		} else added.set(name, next);
	}
	for (const name of removed.keys()) {
		report("neutral", "removed", "operation", name, "removed");
	}
	// A renamed operation is removed and added, and also compared with what it was.
	const unpaired = new Map(added);
	const left = new Map(removed);
	for (const key of SAME_AS) {
		for (const [name, next] of unpaired) {
			const wanted = key(next);
			const found = [...left].find(([, old]) => key(old) === wanted);
			if (wanted === undefined || !found) continue;
			unpaired.delete(name);
			left.delete(found[0]);
			both(`${found[0]} -> ${name}`, found[1], next);
		}
	}
	const guarded = new Set<string>();
	for (const [name, next] of added) {
		const kind = accessKind(next.useCase.access);
		const served = next.outputs.length > 0;
		// A renamed one is compared with what it was.
		let effect: ApiChangeEffect = "neutral";
		if (served && kind === "undeclared") effect = "weaker";
		else if (served && unpaired.has(name)) {
			effect = kind === "public" ? "unknown" : openedBy(before, after, next);
			if (effect === "neutral") guarded.add(name);
		}
		report(
			effect,
			"added",
			"operation",
			name,
			`added, access ${accessSummary(next.useCase.access)}${served ? `, served by ${next.outputs.join(", ")}` : ""}`,
		);
	}
	return guarded;
}

/** The use case that `run` of a job or of a subscription names. */
function runBy(model: Model, run: unknown): string {
	const target = String(data(run).ref ?? run);
	const dot = target.indexOf(".");
	if (dot < 0) return target;
	const command = data(data(model.root.commands)[target.slice(0, dot)]);
	const held = data(command.useCases ?? command.operations)[
		target.slice(dot + 1)
	];
	return String(data(held).ref ?? held);
}

/** Standard use cases that write nothing, so raise no event. */
const READING = ["get", "list", "search", "count", "exists"];
const WRITING_STEPS =
	/"(create|update|delete|restore|increment|patch|invoke|run|service)":/;

/** The entities a use case may write, by the repositories it depends on. */
function writtenBy(model: Model, useCase: Data): readonly string[] {
	const generic = data(useCase.generic).name ?? useCase.generic;
	const implementation = useCase.implementation;
	const writes =
		generic === undefined
			? isOpaque(implementation) || WRITING_STEPS.test(text(implementation))
			: !READING.includes(String(generic));
	if (!writes) return [];
	const repositories = data(model.root.repositories);
	return [
		...Object.values(data(useCase.dependencies)),
		data(useCase.generic).repository ?? useCase.repository,
	]
		.map((value) => data(repositories[String(data(value).ref ?? value)]))
		.map(({ entity }) => String(data(entity).ref ?? entity));
}

/** The jobs a use case enqueues and what subscribes to what it may raise. */
function ranAfter(model: Model, useCase: Data): readonly string[] {
	const jobs = data(model.root.jobs);
	const found: string[] = [];
	const walk = (value: unknown) => {
		if (Array.isArray(value)) value.forEach(walk);
		if (!isData(value)) return;
		const job = data(jobs[String(value.enqueue)]);
		if (job.run !== undefined) found.push(runBy(model, job.run));
		Object.values(value).forEach(walk);
	};
	walk(useCase.implementation);
	const written = writtenBy(model, useCase);
	for (const subscription of Object.values(data(model.root.subscriptions))) {
		const { on, run } = data(subscription);
		if (written.includes(String(on).split(".")[0] as string)) {
			found.push(runBy(model, run));
		}
	}
	return found;
}

/**
 * The use case of an operation and those it leads to, itself or through
 * another: what it calls, the jobs it enqueues and its events run.
 */
function calledBy(model: Model, operation: Operation): readonly string[] {
	const useCases = data(model.root.useCases);
	const called = new Set([operation.name]);
	// A set gives what is added to it while it is walked.
	for (const name of called) {
		const useCase = data(useCases[name]);
		for (const holder of [
			useCase,
			data(useCase.options),
			data(useCase.generic),
		]) {
			const dependencies = data(
				holder.dependencies ?? data(holder.options).dependencies,
			);
			for (const value of Object.values(dependencies)) {
				const ref = String(data(value).ref ?? value);
				if (useCases[ref] !== undefined) called.add(ref);
			}
		}
		for (const ref of ranAfter(model, useCase)) {
			if (useCases[ref] !== undefined) called.add(ref);
		}
	}
	return [...called];
}

/**
 * Whether a new guarded operation opens a use case there was: one that was not
 * served, or one served with an access the new operation does not ask for.
 */
function openedBy(
	before: Model,
	after: Model,
	next: Operation,
): ApiChangeEffect {
	const found = new Set<ApiChangeEffect>();
	for (const name of calledBy(after, next)) {
		const prior = [...before.operations.values()].filter(
			(operation) => operation.name === name,
		);
		if (prior.length === 0) continue;
		const served = prior.filter((operation) => operation.outputs.length > 0);
		if (served.length === 0) found.add("unknown");
		const outputs = new Set(served.flatMap((operation) => operation.outputs));
		if (next.outputs.some((output) => !outputs.has(output))) {
			found.add("unknown");
		}
		for (const { useCase } of served) {
			compareAccess(name, useCase.access, next.useCase.access, (effect) =>
				found.add(effect),
			);
			// What it asked of its callers is not asked of one that calls it.
			const owned =
				data(useCase.access).owner !== undefined ||
				data(data(useCase.generic).options ?? useCase.options).owner !==
					undefined;
			if (name !== next.name && (owned || useCase.limits !== undefined)) {
				found.add("unknown");
			}
		}
	}
	return found.has("weaker")
		? "weaker"
		: found.has("unknown")
			? "unknown"
			: "neutral";
}

// ------------------------------------------------------- the rest of the API

/** Options of a sink that describe and check nothing. */
const PLAIN_SINK_OPTIONS = [
	"title",
	"version",
	"description",
	"tags",
	"servers",
	"info",
];

function checkingStages(pipe: unknown): unknown {
	return list(pipe).map((stage) => {
		const item = data(stage);
		if (!isData(item.options) || !("sink" in item || item.kind === "sink")) {
			return item;
		}
		const options = Object.fromEntries(
			Object.entries(item.options).filter(
				([key]) => !PLAIN_SINK_OPTIONS.includes(key),
			),
		);
		const { options: _, ...rest } = item;
		return Object.keys(options).length > 0 ? { ...rest, options } : rest;
	});
}

function compareOutputs(
	before: Data,
	after: Data,
	/** Whether an exception is one the version declares for the first time. */
	isNew: (exception: string) => boolean,
	report: Report,
) {
	for (const name of keysOf(before, after)) {
		const old = before[name];
		const next = after[name];
		if (same(old, next)) continue;
		// What a new output serves is told by its operations.
		if (old === undefined || next === undefined) {
			const type = old === undefined ? "added" : "removed";
			report("neutral", type, "output", name, type);
			continue;
		}
		const say = (effect: ApiChangeEffect, detail: string) =>
			report(effect, "changed", "output", name, detail);
		const a = data(old);
		const b = data(next);
		const required = (output: Data) => data(output.access).required === true;
		if (required(a) !== required(b)) {
			say(
				required(a) ? "weaker" : "stronger",
				required(a) ? "no longer requires an access" : "now requires an access",
			);
		}
		if (!same(without(a.access, "required"), without(b.access, "required"))) {
			say("unknown", "access changed");
		}
		if (!same(checkingStages(a.pipe), checkingStages(b.pipe))) {
			say("unknown", "its pipe changed: what a stage does cannot be compared");
		} else if (!same(a.pipe, b.pipe)) {
			say("neutral", "it is described otherwise");
		}
		for (const key of keysOf(a, b)) {
			if (["commands", "pipe", "access"].includes(key)) continue;
			if (same(a[key], b[key])) continue;
			const ofNew =
				key === "statuses" &&
				keysOf(data(a[key]), data(b[key])).every(
					(status) =>
						same(data(a[key])[status], data(b[key])[status]) || isNew(status),
				);
			say(
				key === "description" || ofNew ? "neutral" : "unknown",
				`${key} changed`,
			);
		}
	}
}

function compareRepositories(before: Data, after: Data, report: Report) {
	for (const name of keysOf(before, after)) {
		const old = before[name];
		const next = after[name];
		if (same(old, next)) continue;
		const say = (effect: ApiChangeEffect, detail: string) =>
			report(effect, "changed", "repository", name, detail);
		if (old === undefined || next === undefined) {
			const type = old === undefined ? "added" : "removed";
			const other = old === undefined ? after : before;
			const still = old === undefined ? before : after;
			const declared = data(old ?? next);
			// The delete of a parent that stays does something else with them.
			const orphaned = Object.values(data(declared.parents)).some(
				(parent) => still[String(data(parent).repository)] !== undefined,
			);
			const unscoped =
				type === "added" &&
				declared.scope === undefined &&
				[...Object.values(before), ...Object.values(other)].some(
					(repository) =>
						data(repository).scope !== undefined &&
						same(data(repository).entity, declared.entity),
				);
			// Otherwise one that is served is told by its operations.
			report(
				orphaned || unscoped ? "unknown" : "neutral",
				type,
				"repository",
				name,
				orphaned
					? `${type}, with a parent that stays`
					: unscoped
						? "added without the scope another of its entity has"
						: type,
			);
			continue;
		}
		requirement("the scope", data(old).scope, data(next).scope, say);
		// What may be done opens nothing until an operation does it.
		const { scope: _, actions: __, indexes: had, ...a } = data(old);
		const { scope: ___, actions: ____, indexes: has, ...b } = data(next);
		const indexesKept = Object.entries(data(had)).every(([key, index]) =>
			same(data(has)[key], index),
		);
		if (same(a, b) && same(had, has)) {
			if (!same(data(old).actions, data(next).actions)) {
				say("neutral", "what may be done with it changed");
			}
			continue;
		}
		say(
			same(bare(a), bare(b)) && indexesKept ? "neutral" : "unknown",
			"declaration changed",
		);
	}
}

function compareTeams(before: Data, after: Data, report: Report) {
	for (const name of keysOf(before, after)) {
		const old = before[name];
		const next = after[name];
		if (same(old, next)) continue;
		const say = (effect: ApiChangeEffect, detail: string) =>
			report(effect, "changed", "team", name, detail);
		if (old === undefined || next === undefined) {
			const type = old === undefined ? "added" : "removed";
			report("unknown", type, "team", name, type);
			continue;
		}
		const { roles: oldRoles, ...a } = data(old);
		const { roles: nextRoles, ...b } = data(next);
		const roles = data(oldRoles);
		const others = data(nextRoles);
		for (const role of keysOf(roles, others)) {
			if (roles[role] === undefined) {
				say("unknown", `new role "${role}" with ${text(others[role])}`);
				continue;
			}
			for (const scope of list(others[role])) {
				if (!list(roles[role]).includes(scope)) {
					say("weaker", `the role "${role}" gained the scope ${text(scope)}`);
				}
			}
			for (const scope of list(roles[role])) {
				if (!list(others[role]).includes(scope)) {
					say("stronger", `the role "${role}" lost the scope ${text(scope)}`);
				}
			}
		}
		if (!same(bare(a), bare(b)))
			say("unknown", "who it is made of, or what manages it, changed");
	}
}

/** A key that was masked and is not, and one that callers may now change. */
function compareFields(before: Model, after: Model, report: Report) {
	for (const section of ["entities", "records", "blueprints", "environments"]) {
		const next = data(after.root[section]);
		for (const [name, declared] of Object.entries(data(before.root[section]))) {
			// A declaration that is gone shows nothing.
			if (next[name] === undefined) continue;
			const masked = maskedKeys(after, name);
			for (const key of maskedKeys(before, name)) {
				if (masked.has(key)) continue;
				report(
					"weaker",
					"changed",
					"field",
					`${section}.${name}.${key}`,
					"is no longer sensitive, so it is not masked",
				);
			}
			const encrypted = encryptedKeysOf(data(next[name]));
			for (const key of encryptedKeysOf(data(declared))) {
				if (encrypted.includes(key)) continue;
				report(
					"weaker",
					"changed",
					"field",
					`${section}.${name}.${key}`,
					"is no longer encrypted in the store",
				);
			}
			const changeable = (item: unknown) =>
				list(data(data(item).options).change ?? data(item).change);
			for (const key of changeable(next[name])) {
				if (changeable(declared).includes(key)) continue;
				report(
					"unknown",
					"changed",
					"field",
					`${section}.${name}.${String(key)}`,
					"may now be changed",
				);
			}
		}
	}
}

/** A formula may restrict what its operations do, so one that goes or changes is not ranked. */
function compareFormulas(
	before: Data,
	after: Data,
	given: GivenByFormulas,
	report: Report,
) {
	const entries = (value: unknown) =>
		new Map(list(value).map((entry) => [formulaName(entry), entry]));
	for (const entity of keysOf(before, after)) {
		const old = entries(before[entity]);
		const next = entries(after[entity]);
		for (const [name] of next) {
			if (old.has(name)) continue;
			const parts = [...(given.parts.get(`${entity}.${name}`) ?? [])];
			report(
				"unknown",
				"added",
				"declaration",
				`entities.${entity}.formulas.${name}`,
				`formula added${parts.length === 0 ? "" : `: it gives ${parts.join(", ")}`}`,
			);
		}
		for (const [name, entry] of old) {
			const name_ = `entities.${entity}.formulas.${name}`;
			if (!next.has(name)) {
				report("unknown", "removed", "declaration", name_, "formula removed");
			} else if (!same(entry, next.get(name))) {
				report("unknown", "changed", "declaration", name_, "formula changed");
			}
		}
	}
}

const OWN_SECTIONS = [
	"useCases",
	"commands",
	"outputs",
	"repositories",
	"teams",
];

/**
 * Sections that do nothing by themselves: one declared or removed there opens
 * nothing, unless what is served reaches it. Anything else, a subscription, a
 * job, a schedule or a section not known here, is not ranked.
 */
const INERT = [
	"entities",
	"records",
	"blueprints",
	"views",
	"exceptions",
	"properties",
	"services",
];

/** A declaration without what only describes it. */
function bare(declaration: unknown): unknown {
	if (!isData(declaration)) return declaration;
	const { description: _, deprecated: __, tags: ___, ...rest } = declaration;
	return rest;
}

/**
 * The names that what runs in `model` leads to, itself or through another,
 * leaving out the new operations that pass: what only they reach passes too.
 */
function reachedBy(
	model: Model,
	without: ReadonlySet<string>,
): ReadonlySet<string> {
	const declared = new Map<string, string>();
	const roots: unknown[] = [];
	for (const [section, value] of Object.entries(model.root)) {
		if (!isData(value)) continue;
		if (INERT.includes(section)) {
			for (const [name, item] of Object.entries(value)) {
				declared.set(name, text(item));
			}
		} else if (section === "repositories" || section === "useCases") {
			for (const [name, item] of Object.entries(value)) {
				declared.set(name, text(item));
			}
		} else if (section === "commands") {
			// What they serve is told operation by operation, below.
			for (const command of Object.values(value)) {
				const { useCases: _, operations: __, ...rest } = data(command);
				roots.push(rest);
			}
		} else roots.push(value);
	}
	for (const [id, { name, useCase, outputs }] of model.operations) {
		if (outputs.length > 0 && !without.has(id)) roots.push(name, useCase);
	}
	const reached = new Set<string>();
	const queue = roots.map(text);
	for (let item = queue.pop(); item !== undefined; item = queue.pop()) {
		for (const word of item.match(/[A-Za-z_$][\w$]*/g) ?? []) {
			const next = declared.get(word);
			if (next === undefined || reached.has(word)) continue;
			reached.add(word);
			queue.push(next);
		}
	}
	return reached;
}

/** A view that only lost fields shows less. */
function onlyShowsLess(before: unknown, after: unknown): boolean {
	const { fields: old, ...a } = data(bare(before));
	const { fields: next, ...b } = data(bare(after));
	return (
		same(a, b) &&
		isData(old) &&
		isData(next) &&
		Object.entries(next).every(([key, field]) => same(old[key], field))
	);
}

function compareDeclarations(
	before: Model,
	after: Model,
	guarded: ReadonlySet<string>,
	report: Report,
) {
	const reached = reachedBy(after, guarded);
	for (const section of keysOf(before.root, after.root)) {
		if (OWN_SECTIONS.includes(section)) continue;
		const old = before.root[section];
		const next = after.root[section];
		if (same(old, next)) continue;
		if (!isData(old ?? {}) || !isData(next ?? {})) {
			report("unknown", "changed", "declaration", section, "changed");
			continue;
		}
		for (const name of keysOf(data(old), data(next))) {
			let a = data(old)[name];
			let b = data(next)[name];
			if (section === "entities" && a !== undefined && b !== undefined) {
				a = withoutFormulas(before, after, name, a);
				b = withoutFormulas(after, before, name, b);
			}
			if (same(a, b)) continue;
			const type =
				a === undefined ? "added" : b === undefined ? "removed" : "changed";
			const neutral =
				type === "changed"
					? same(bare(a), bare(b)) ||
						(section === "views" && onlyShowsLess(a, b))
					: INERT.includes(section) &&
						(type === "removed" ||
							section === "exceptions" ||
							!reached.has(name));
			report(
				neutral ? "neutral" : "unknown",
				type,
				"declaration",
				`${section}.${name}`,
				type,
			);
		}
	}
	// What a command gives its operations, beyond the operations themselves.
	const commands = data(before.root.commands);
	const others = data(after.root.commands);
	for (const name of keysOf(commands, others)) {
		if (commands[name] === undefined || others[name] === undefined) {
			const type = commands[name] === undefined ? "added" : "removed";
			// What it serves is told operation by operation.
			if (!same(commands[name], others[name])) {
				report("neutral", type, "declaration", `commands.${name}`, type);
			}
			continue;
		}
		const described = (command: unknown) => {
			const { description, deprecated, tags } = data(command);
			return { description, deprecated, tags };
		};
		if (!same(described(commands[name]), described(others[name]))) {
			report(
				"neutral",
				"changed",
				"declaration",
				`commands.${name}`,
				"it is described otherwise",
			);
		}
		const rest = (command: unknown) => {
			const {
				useCases: _,
				operations: __,
				resources,
				...more
			} = data(bare(command));
			// Each operation of a resource was compared on its own.
			return before.served && after.served ? more : { ...more, resources };
		};
		const a = rest(commands[name]);
		const b = rest(others[name]);
		for (const key of keysOf(a, b)) {
			if (same(a[key], b[key])) continue;
			report(
				"unknown",
				"changed",
				"declaration",
				`commands.${name}.${key}`,
				"changed",
			);
		}
	}
}

/** What neither side shows: code, of use cases served in both. */
function notesOf(before: Model, after: Model): readonly string[] {
	const hidden = [...after.operations]
		.filter(
			([name, { useCase }]) =>
				isOpaque(useCase.implementation) && before.operations.has(name),
		)
		.map(([name]) => name)
		.sort();
	const notes =
		hidden.length > 0
			? [
					`The code of ${hidden.join(", ")} is not compared: a check written there may have changed.`,
				]
			: [];
	const code = /"(import|kind":"opaque)"/;
	if (code.test(text(after.root.outputs))) {
		notes.push(
			"Stages written by hand are not compared: only that they are there.",
		);
	}
	return notes;
}

const ORDER: readonly ApiChangeEffect[] = [
	"weaker",
	"unknown",
	"stronger",
	"neutral",
];

/**
 * Compares the API of two versions: operations added, removed and changed, and
 * whether each change lets more or less through. Both sides must be of the same
 * kind. Throws `TypeError` for what is neither a spec nor a `describe()`
 * output, and for a mix of the two.
 */
export function diffApi(
	before: ApiDiffSide,
	after: ApiDiffSide,
	options: CodegenOptions = {},
): ApiDiff {
	const old = modelOf(before, before.options ?? options);
	const next = modelOf(after, after.options ?? options);
	if (old.kind !== next.kind) {
		throw new TypeError(
			`compare two specs or two describe() outputs, not a ${old.kind} and a ${next.kind}`,
		);
	}
	const changes: ApiChange[] = [];
	const report: Report = (effect, type, subject, name, detail) => {
		changes.push({ effect, type, subject, name, detail });
	};
	const guarded = compareOperations(old, next, report);
	compareOutputs(
		data(old.root.outputs),
		data(next.root.outputs),
		(name) =>
			data(old.root.exceptions)[name] === undefined &&
			data(next.root.exceptions)[name] !== undefined,
		report,
	);
	compareRepositories(
		data(old.root.repositories),
		data(next.root.repositories),
		report,
	);
	compareTeams(data(old.root.teams), data(next.root.teams), report);
	compareFields(old, next, report);
	compareFormulas(old.formulas, next.formulas, next.given, report);
	compareDeclarations(old, next, guarded, report);
	// Whatever no rule reads is still a difference, and not ranked.
	// The `resources` of a command are read through the operations they give.
	const whole = (model: Model) => {
		if (!(old.served && next.served)) return model.root;
		const commands = Object.fromEntries(
			Object.entries(data(model.root.commands)).map(([name, command]) => [
				name,
				without(command, "resources"),
			]),
		);
		return { ...model.root, commands };
	};
	if (changes.length === 0 && !same(whole(old), whole(next))) {
		report(
			"unknown",
			"changed",
			"declaration",
			"application",
			"it differs in a way the comparison does not read",
		);
	}
	changes.sort(
		(a, b) =>
			ORDER.indexOf(a.effect) - ORDER.indexOf(b.effect) ||
			a.name.localeCompare(b.name, "en") ||
			a.detail.localeCompare(b.detail, "en"),
	);
	return { changes, notes: notesOf(old, next) };
}

/** What makes a comparison fail: `weaker` (and `unknown`), or `any` change. */
export type ApiDiffGate = "weaker" | "any";

export const API_DIFF_GATES: readonly ApiDiffGate[] = ["weaker", "any"];

/** Whether `diff` has what `gate` refuses. */
export function apiDiffFails(diff: ApiDiff, gate: ApiDiffGate): boolean {
	return gate === "any"
		? diff.changes.length > 0
		: diff.changes.some(
				({ effect }) => effect === "weaker" || effect === "unknown",
			);
}

/** The text `afora diff` prints: a line for each change, then what is not compared. */
export function apiDiffText(diff: ApiDiff): string {
	const marks = { added: "+", removed: "-", changed: "~" } as const;
	const lines = diff.changes.map(
		({ effect, type, subject, name, detail }) =>
			`${effect.padEnd(8)} ${marks[type]} ${subject} ${name}: ${detail}`,
	);
	if (lines.length === 0) lines.push("No change to the API.");
	else {
		const counts = ORDER.map((effect) => ({
			effect,
			count: diff.changes.filter((change) => change.effect === effect).length,
		})).filter(({ count }) => count > 0);
		lines.push(
			"",
			counts.map(({ effect, count }) => `${count} ${effect}`).join(", "),
		);
	}
	for (const note of diff.notes) lines.push(`note: ${note}`);
	return `${lines.join("\n")}\n`;
}
