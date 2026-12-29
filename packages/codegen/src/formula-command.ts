/** `add` and `explain` (#687): a formula seen before it is written, and what an entity has after; and `eject` (#688), which writes it out. */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { knownFormulas } from "./catalog";
import { checkSpec } from "./check";
import { diffApi } from "./diff";
import { extractSpec } from "./extract";
import { type Ejected, ejectFormula } from "./formula-eject";
import { extendersOf } from "./formula-extenders";
import { installedFormulas } from "./formula-installed";
import { forgetFormula, lockFileOf, recordFormula } from "./formula-lock";
import { installFormulas } from "./formula-packages";
import { entityOfRepository } from "./formula-parts";
import {
	explainEntity,
	explainText,
	type FormulasPreview,
	previewFormulas,
	previewText,
} from "./formula-preview";
import { unreadText } from "./formulas";
import { type GeneratedFile, generate } from "./generate";
import { JsonRefusal, withJsonValue } from "./json-edit";
import { loadSpec } from "./load";
import { lineDiff, remotesOf } from "./remotes";
import { isObject } from "./spec/field";
import type {
	CodegenOptions,
	ResolvedSpec,
	Spec,
	SpecIssue,
} from "./spec/types";
import { writeGenerated } from "./write";

type Json = Record<string, unknown>;

/** What a command reads and says through `main`. */
export interface CommandTools {
	/** The command the user typed. */
	readonly bin: string;
	readonly usage: () => string;
	/** Takes the flag `name` and its value out of `args`. */
	readonly flag: (args: string[], name: string) => string | undefined;
	/** Prints `text` as it is. */
	readonly print: (text: string) => void;
	readonly say: (text: string) => void;
	readonly warn: (text: string) => void;
	readonly report: (issues: readonly SpecIssue[]) => void;
	readonly catalogs: (args: string[]) => Promise<{
		readonly options: CodegenOptions;
		readonly issues: readonly SpecIssue[];
	}>;
	readonly imports: (args: string[]) => Record<string, string>;
	readonly application: (
		target: string,
		command: string,
	) => Promise<Parameters<typeof extractSpec>[0] | undefined>;
	/** Asks the person at a terminal; without it nothing is asked, and nothing written unless told to. */
	readonly confirm?: (question: string) => Promise<boolean>;
}

/** A value of a spec to set. */
interface SpecEdit {
	readonly path: readonly string[];
	readonly value: unknown;
}

/** What a caller asks `afora add` for. */
interface FormulaRequest {
	readonly formula: string;
	readonly entity: string;
	readonly options?: Json;
	readonly without?: readonly string[];
	/** Who may call each use case of the formula, by its name in the resource. */
	readonly access?: Json;
}

const plain = (value: unknown): Json => (isObject(value) ? value : {});

/** `spec` with `edits` made. */
function withEdits(spec: Json, edits: readonly SpecEdit[]): Json {
	const next = structuredClone(spec);
	for (const { path, value } of edits) {
		let at = next;
		for (const key of path.slice(0, -1)) {
			if (!Object.hasOwn(at, key) || !isObject(at[key])) at[key] = {};
			at = at[key] as Json;
		}
		at[path.at(-1) as string] = value;
	}
	return next;
}

/** Whether `access` of a resource is one for all of it, and not one for each operation. */
const isOneAccess = (access: unknown): boolean =>
	isObject(access) &&
	Object.keys(access).length > 0 &&
	Object.keys(access).every((key) =>
		[
			"public",
			"scopes",
			"owner",
			"context",
			"tenant",
			"verified",
			"secondFactor",
		].includes(key),
	);

/** What to set in `spec`, as written, for `request`; a text says why it cannot be. */
function formulaEdits(
	spec: Json,
	{ formula, entity, options = {}, without = [], access = {} }: FormulaRequest,
): readonly SpecEdit[] | string {
	const known = knownFormulas().map(({ name }) => name);
	if (!known.includes(formula)) {
		return `"${formula}" is not a standard formula, nor one of a package of the project: ${known.join(", ")}.${unreadText()}`;
	}
	if (Object.hasOwn(options, "use")) {
		return `"use" is not an option of "${formula}": it says which formula an entry is, and the command has it already.`;
	}
	const entities = plain(spec.entities);
	const declared = Object.hasOwn(entities, entity)
		? entities[entity]
		: undefined;
	if (!isObject(declared)) {
		return `The spec declares no entity "${entity}": ${Object.keys(entities).join(", ") || "it has none"}. One of a spec it extends is changed there.`;
	}
	const listed = Array.isArray(declared.formulas) ? declared.formulas : [];
	if (listed.some((each) => each === formula || plain(each).use === formula)) {
		return `"${entity}" has the formula "${formula}" already.`;
	}
	const entry =
		Object.keys(options).length === 0 && without.length === 0
			? formula
			: {
					use: formula,
					...options,
					...(without.length === 0 ? {} : { without }),
				};
	const edits: SpecEdit[] = [
		{ path: ["entities", entity, "formulas"], value: [...listed, entry] },
	];
	if (Object.keys(access).length === 0) return edits;
	let served = false;
	for (const [command, held] of Object.entries(plain(spec.commands))) {
		for (const [repository, resource] of Object.entries(
			plain(plain(held).resources),
		)) {
			if (entityOfRepository(spec, repository) !== entity) continue;
			served = true;
			const now = plain(resource).access;
			if (isOneAccess(now)) {
				return `The resource "${repository}" of "${command}" has one access for all of it, ${JSON.stringify(now)}, which the formula takes too. Write one for each operation there first, to give others.`;
			}
			for (const [part, value] of Object.entries(access)) {
				edits.push({
					path: ["commands", command, "resources", repository, "access", part],
					value,
				});
			}
		}
	}
	return served
		? edits
		: `No command has a resource over "${entity}" to hold an access: add "resources" to one first.`;
}

/** The operations of a resource, with whether their path ends with the id. */
const ACTIONS: Readonly<Record<string, boolean>> = {
	create: false,
	list: false,
	get: true,
	update: true,
	delete: true,
};
const ID = "/{id}";

/**
 * `spec`, read from an application, with the resources that give the
 * standard use cases of `entity`: `describe()` has each use case alone, and
 * a formula is served by a resource. As it was when that would say another
 * thing.
 */
function withResources(
	spec: Json,
	entity: string,
	options: CodegenOptions,
): Json {
	const next = structuredClone(spec);
	const useCases = plain(next.useCases);
	for (const command of Object.values(plain(next.commands))) {
		const { useCases: served, resources } = plain(command);
		const given: Record<string, Json> = {};
		for (const [operation, name] of Object.entries(plain(served))) {
			const useCase = plain(useCases[String(name)]);
			const { generic, repository, route, access, ...more } = useCase;
			const path = plain(route).path;
			const withId = ACTIONS[operation];
			if (
				generic !== operation ||
				withId === undefined ||
				typeof path !== "string" ||
				typeof repository !== "string" ||
				path.endsWith(ID) !== withId ||
				entityOfRepository(next, repository) !== entity ||
				Object.keys(more).length > 0 ||
				Object.hasOwn(plain(resources), repository)
			) {
				continue;
			}
			given[repository] ??= {
				path: withId ? path.slice(0, -ID.length) : path,
				actions: [],
			};
			const resource = given[repository] as Json;
			(resource.actions as string[]).push(operation);
			if (access !== undefined) {
				resource.access = { ...plain(resource.access), [operation]: access };
			}
			delete useCases[String(name)];
			delete (served as Json)[operation];
		}
		if (Object.keys(given).length > 0) {
			(command as Json).resources = { ...plain(resources), ...given };
		}
	}
	const same =
		checkSpec(next, {}, options).issues.length === 0 &&
		diffApi({ value: spec }, { value: next }, options).changes.length === 0;
	return same ? next : spec;
}

/** The formula an entry of `formulas` names. */
const nameOf = (entry: unknown): string =>
	String(typeof entry === "string" ? entry : plain(entry).use);

/** What to write by hand in an application in TypeScript. */
function editsInTypeScript(edits: readonly SpecEdit[], entity: string): string {
	const lines: string[] = [];
	const [formulas, ...accesses] = edits;
	const { exports } = installedFormulas();
	const contextOf = (name: string): string => {
		const from = exports.get(name);
		return from === undefined
			? `ctx.${name}`
			: `${from.export}.context.${name}`;
	};
	const listed = (formulas?.value ?? []) as readonly unknown[];
	for (const { module, export: exported } of new Map(
		listed
			.flatMap((entry) => exports.get(nameOf(entry)) ?? [])
			.map((from) => [`${from.module}#${from.export}`, from]),
	).values()) {
		lines.push(`import { ${exported} } from ${JSON.stringify(module)};`, "");
	}
	const standard = listed.some((entry) => !exports.has(nameOf(entry)));
	const entries = listed.map((entry) => {
		if (typeof entry === "string") return contextOf(entry);
		const { use, without, ...options } = plain(entry);
		const made =
			Object.keys(options).length === 0
				? contextOf(String(use))
				: `${contextOf(String(use))}(${JSON.stringify(options)})`;
		return without === undefined
			? made
			: `{ use: ${made}, without: ${JSON.stringify(without)} }`;
	});
	lines.push(
		`In the options of the entity "${entity}":`,
		"",
		`\tformulas: ${standard ? "(ctx) => " : ""}[${entries.join(", ")}],`,
	);
	const places = new Map<string, Json>();
	for (const { path, value } of accesses) {
		const [, command, , repository, , part] = path as string[];
		const at = `In "access" of resourceOf(${repository}, ...), in the command "${command}":`;
		places.set(at, { ...places.get(at), [part as string]: value });
	}
	for (const [at, access] of places) {
		lines.push(
			"",
			at,
			"",
			...Object.entries(access).map(
				([part, value]) => `\t${part}: ${JSON.stringify(value)},`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

/** An option given as a JSON object; `undefined` when it is not one. */
function jsonFlag(text: string | undefined): Json | undefined {
	if (text === undefined) return {};
	try {
		const value = JSON.parse(text);
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

/** Takes the flag `name`, with no value, out of `args`; whether it was there. */
export function taken(args: string[], name: string): boolean {
	const at = args.indexOf(name);
	if (at !== -1) args.splice(at, 1);
	return at !== -1;
}

export const DEFAULT_SPEC = "afora.json";

/** The spec `target` names, a file or an application read through `extract`; `undefined` once told why not. */
export async function specOf(
	target: string,
	command: string,
	options: CodegenOptions,
	imports: Record<string, string>,
	tools: CommandTools,
): Promise<
	| {
			readonly spec: Spec;
			readonly extended: Readonly<Record<string, ResolvedSpec>>;
	  }
	| undefined
> {
	if (!target.includes("#")) return loadSpec(resolve(target), options);
	const app = await tools.application(target, command);
	if (app === undefined) return undefined;
	const { services, formulas } = options;
	return {
		spec: extractSpec(app, {
			...(Object.keys(imports).length > 0 ? { imports } : {}),
			...(services ? { services } : {}),
			...(formulas ? { formulas } : {}),
		}),
		extended: {},
	};
}

/**
 * `add`: shows what a formula would give an entity and, once confirmed,
 * writes it in the spec; 0, 1 when nothing was written for a reason, 2 for a
 * command used wrongly.
 */
export async function addCommand(
	args: string[],
	tools: CommandTools,
): Promise<number> {
	const { bin, flag, print, say, warn } = tools;
	const entity = flag(args, "--to");
	const options = jsonFlag(flag(args, "--options"));
	const access = jsonFlag(flag(args, "--access"));
	const lock = flag(args, "--lock");
	const without = flag(args, "--without")?.split(",").filter(Boolean);
	const format = flag(args, "--format") ?? "text";
	const dry = taken(args, "--dry");
	const yes = taken(args, "--yes");
	const imports = tools.imports(args);
	const catalogs = await tools.catalogs(args);
	const [formula, target = DEFAULT_SPEC, ...rest] = args;
	if (
		formula === undefined ||
		entity === undefined ||
		options === undefined ||
		access === undefined ||
		rest.length > 0 ||
		(format !== "text" && format !== "json") ||
		(dry && yes)
	) {
		warn(
			`add needs <formula> --to <Entity>, --options and --access as JSON objects, --format text|json, and one of --dry and --yes at most.\n\n${tools.usage()}`,
		);
		return 2;
	}
	if (catalogs.issues.length > 0) {
		tools.report(catalogs.issues);
		return 1;
	}
	const loaded = await specOf(target, "add", catalogs.options, imports, tools);
	if (loaded === undefined) return 1;
	const read = loaded.spec as unknown as Json;
	const before = target.includes("#")
		? withResources(read, entity, catalogs.options)
		: read;
	installFormulas(undefined, catalogs.options.formulas ?? []);
	const edits = formulaEdits(before, {
		formula,
		entity,
		options,
		access,
		...(without === undefined ? {} : { without }),
	});
	if (typeof edits === "string") {
		warn(edits);
		return 1;
	}
	const preview = previewFormulas(
		before,
		withEdits(before, edits),
		{ before: loaded.extended, after: loaded.extended },
		catalogs.options,
	);
	const done = (written: boolean, extra: Json = {}) => {
		if (format === "json") {
			print(
				`${JSON.stringify({ written, ...preview, edits, ...extra }, null, "\t")}\n`,
			);
		}
	};
	if (format === "text") print(previewText(preview));

	if (target.includes("#")) {
		const code = editsInTypeScript(edits, entity);
		if (format === "text") {
			print(`\n${code}`);
			say(
				"\nThe application is in TypeScript: write it there. Nothing was written.",
			);
		}
		done(false, { code });
		return preview.valid ? 0 : 1;
	}

	const file = resolve(target);
	const text = readFileSync(file, "utf8");
	let next = text;
	try {
		for (const { path, value } of edits)
			next = withJsonValue(next, path, value);
	} catch (error) {
		if (!(error instanceof JsonRefusal)) throw error;
		warn(`${target} cannot be edited: ${error.message}.`);
		return 1;
	}
	if (format === "text") {
		print(`\n${lineDiff(target, text, next, "with the formula")}`);
	}
	if (!preview.valid) {
		done(false);
		if (format === "text") warn(refusalOf(preview));
		return 1;
	}
	if (dry) {
		done(false);
		if (format === "text") say("Nothing was written (--dry).");
		return 0;
	}
	const confirmed =
		yes ||
		(format === "text" &&
			tools.confirm !== undefined &&
			(await tools.confirm(`Write it in ${target}?`)));
	if (!confirmed) {
		done(false);
		if (format === "text") warn("Nothing was written: pass --yes to write it.");
		return 1;
	}
	// The person had time to change it.
	if (readFileSync(file, "utf8") !== text) {
		done(false);
		warn(`${target} changed meanwhile: nothing was written. Run it again.`);
		return 1;
	}
	writeFileSync(file, next);
	done(true);
	const quiet = () => {};
	if (format === "text") {
		say(`wrote ${target}. Run ${bin} generate to write the code.`);
	}
	recordFormula(lockFileOf(target, lock), formula, catalogs.options, {
		say: format === "text" ? say : quiet,
		warn,
	});
	return 0;
}

/** Why a preview cannot be written. */
function refusalOf({ issues }: FormulasPreview): string {
	return issues.length > 0
		? "Nothing was written: the spec would not be valid."
		: `Nothing was written: say who may call each use case, as in --access '{ "<use case>": { "scopes": ["<scope>"] } }', or { "public": true } for anyone.`;
}

/** `explain`: where each part of an entity, and of what serves it, comes from. */
export async function explainCommand(
	args: string[],
	tools: CommandTools,
): Promise<number> {
	const { flag, print, warn } = tools;
	const format = flag(args, "--format") ?? "text";
	const imports = tools.imports(args);
	const catalogs = await tools.catalogs(args);
	const [entity, target = DEFAULT_SPEC, ...rest] = args;
	if (
		entity === undefined ||
		rest.length > 0 ||
		(format !== "text" && format !== "json")
	) {
		warn(`explain needs <Entity>, and --format text|json.\n\n${tools.usage()}`);
		return 2;
	}
	const loaded = await specOf(
		target,
		"explain",
		catalogs.options,
		imports,
		tools,
	);
	if (loaded === undefined) return 1;
	const checked = checkSpec(loaded.spec, loaded.extended, catalogs.options);
	const issues = [...catalogs.issues, ...checked.issues];
	if (issues.length > 0) {
		tools.report(issues);
		return 1;
	}
	const parts = explainEntity(checked, entity);
	if (parts === undefined) {
		warn(`The spec has no entity "${entity}".`);
		return 1;
	}
	print(
		format === "json"
			? `${JSON.stringify({ entity, parts }, null, "\t")}\n`
			: explainText(entity, parts),
	);
	return 0;
}

/** Tells what the specs of the project that extend `file` would lose; `false` when one would not be the same. */
async function extendersStay(
	file: string,
	ejected: Ejected,
	options: CodegenOptions,
	{ say, warn }: CommandTools,
): Promise<boolean> {
	const { root, found, partial } = await extendersOf(
		file,
		ejected.spec as unknown as Spec,
		options,
	);
	for (const { path, changes, unread } of found) {
		if (unread !== undefined) warn(`${path} was not compared: ${unread}.`);
		else if (changes.length === 0) say(`${path} stays the same.`);
		else {
			warn(`${path} would not stay the same:`);
			for (const change of changes) warn(`  ${change}`);
		}
	}
	if (partial) warn(`${root} has too many directories: not all were read.`);
	else if (found.length === 0)
		say(
			`No afora.json found under ${root} extends this one (linked directories are not read).`,
		);
	const stay = found.every(({ changes }) => changes.length === 0);
	if (!stay) {
		warn(
			"Nothing was written: write in those specs what they would lose first, by hand and with the same options, then run it again.",
		);
	}
	return stay;
}

/** The declarations of `after` that `before` does not have, file by file. */
function newCode(
	before: readonly GeneratedFile[],
	after: readonly GeneratedFile[],
): string {
	const blocksOf = (contents: string) => contents.trimEnd().split("\n\n");
	return after
		.flatMap(({ path, contents }) => {
			const old = blocksOf(
				before.find((file) => file.path === path)?.contents ?? "",
			);
			const added = blocksOf(contents).filter((block) => !old.includes(block));
			return added.length === 0
				? []
				: [`// ${path}\n\n${added.join("\n\n")}\n`];
		})
		.join("\n");
}

/**
 * `eject`: writes what a formula gives an entity as declarations, once
 * confirmed, and generates again; the exit codes of `add`.
 */
export async function ejectCommand(
	args: string[],
	tools: CommandTools,
): Promise<number> {
	const { flag, print, say, warn } = tools;
	const entity = flag(args, "--from");
	const only = flag(args, "--only");
	const lock = flag(args, "--lock");
	const dry = taken(args, "--dry");
	const yes = taken(args, "--yes");
	const imports = tools.imports(args);
	const catalogs = await tools.catalogs(args);
	const { options } = catalogs;
	const [formula, target = DEFAULT_SPEC, ...rest] = args;
	if (
		formula === undefined ||
		entity === undefined ||
		rest.length > 0 ||
		(dry && yes)
	) {
		warn(
			`eject needs <formula> --from <Entity>, and one of --dry and --yes at most.\n\n${tools.usage()}`,
		);
		return 2;
	}
	const loaded = await specOf(target, "eject", options, imports, tools);
	if (loaded === undefined) return 1;
	const { spec, extended } = loaded;
	const checked = checkSpec(spec, extended, options);
	const issues = [...catalogs.issues, ...checked.issues];
	if (issues.length > 0) {
		tools.report(issues);
		return 1;
	}
	const ejected = ejectFormula(
		spec,
		extended,
		{ formula, entity, ...(only === undefined ? {} : { only }) },
		options,
	);
	if (typeof ejected === "string") {
		warn(ejected);
		return 1;
	}
	const next = ejected.spec as unknown as Spec;
	say(
		`Written out: ${ejected.written.join(", ") || "nothing, as the formula gives nothing here"}.`,
	);
	say(
		`This goes one way: from then on it is yours, and a newer version of "${formula}" no longer changes ${only === undefined ? `"${entity}"` : `"${only}"`}. Stored data stays as it is.`,
	);
	if (ejected.lost.length > 0) {
		warn(
			`A spec that extends this one and serves "${entity}" with its own resources no longer gets, from "${formula}": ${ejected.lost.join("; ")}. A use case it writes by hand is no longer refused without those options either. Run ${tools.bin} diff on each, as it was and as it is.`,
		);
		if (
			!target.includes("#") &&
			!(await extendersStay(resolve(target), ejected, options, tools))
		) {
			return 1;
		}
	}

	if (target.includes("#")) {
		print(
			`\n${newCode(generate(spec, extended, options), generate(next, extended, options))}`,
		);
		say(
			"\nThe application is in TypeScript: write it there. Nothing was written.",
		);
		return 0;
	}

	const file = resolve(target);
	const text = readFileSync(file, "utf8");
	let edited = text;
	try {
		for (const [collection, name] of ejected.changed) {
			edited = withJsonValue(
				edited,
				[collection, name],
				plain(ejected.spec[collection])[name],
			);
		}
	} catch (error) {
		if (!(error instanceof JsonRefusal)) throw error;
		warn(`${target} cannot be edited: ${error.message}.`);
		return 1;
	}
	print(`\n${lineDiff(target, text, edited, "without the formula")}`);

	// Refused before anything is written, as generate refuses it. The code of
	// a spec with remotes needs their documents, which only generate reads.
	const files =
		Object.keys(remotesOf(next)).length > 0
			? undefined
			: generate(next, extended, options);
	const root = dirname(file);
	if (files !== undefined) {
		const { refused } = await writeGenerated(root, files, { dryRun: true });
		if (refused.length > 0) {
			for (const { path, reason } of refused) {
				warn(`refused ${path}: ${reason}`);
			}
			warn("Nothing was written.");
			return 1;
		}
	}
	if (dry) {
		say("Nothing was written (--dry).");
		return 0;
	}
	if (!yes && !(await tools.confirm?.(`Write it in ${target}?`))) {
		warn("Nothing was written: pass --yes to write it.");
		return 1;
	}
	if (readFileSync(file, "utf8") !== text) {
		warn(`${target} changed meanwhile: nothing was written. Run it again.`);
		return 1;
	}
	writeFileSync(file, edited);
	say(`wrote ${target}`);
	forgetFormula(lockFileOf(target, lock), formula, next, extended, tools);
	if (files === undefined) {
		say(`Run ${tools.bin} generate to write the code.`);
		return 0;
	}
	const result = await writeGenerated(root, files);
	for (const path of result.written) say(`wrote ${path}`);
	for (const path of result.removed) say(`removed ${path}`);
	return result.refused.length > 0 ? 1 : 0;
}
