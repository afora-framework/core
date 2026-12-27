/**
 * The formulas in `afora.lock.json` (#689): what each one gave when its
 * version was accepted, beside the stored shapes `schema lock` writes there.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { schemaLockOf } from "@afora/core/adapters";
import {
	type FormulaCatalogEntry,
	type FormulaVersionChange,
	formulaChangesOf,
	stdFormulaEntriesOf,
} from "@afora/core/experimental";
import { aroundFormula } from "./formula-around";
import { checkEntryNames, visible } from "./formula-data";
import { issue } from "./scope";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec, SpecIssue } from "./spec/types";

type Json = Record<string, unknown>;
type Extended = Readonly<Record<string, ResolvedSpec>>;

const LOCK_FILE = "afora.lock.json";

/** Why a lock cannot be read. */
export class LockRefusal extends Error {}

interface FormulaLock {
	readonly file: string;
	/** All that is in the file, or an empty lock. */
	readonly value: Json;
	readonly formulas: Readonly<Record<string, FormulaCatalogEntry>>;
}

/** The lock of `target`: beside a spec, and in the current directory for an application. */
export const lockFileOf = (target: string, given?: string): string =>
	given !== undefined
		? resolve(given)
		: target.includes("#")
			? resolve(LOCK_FILE)
			: join(dirname(resolve(target)), LOCK_FILE);

/** Reads the lock `file`, empty when it is not there. Throws a `LockRefusal`. */
export function readLock(file: string): FormulaLock {
	const refuse = (reason: string): never => {
		throw new LockRefusal(`${file} is not a lock: ${reason}.`);
	};
	if (!existsSync(file)) {
		return { file, value: { lockVersion: 1, entities: {} }, formulas: {} };
	}
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return refuse("it is not JSON");
	}
	if (!isObject(value) || value.lockVersion !== 1) {
		return refuse('expected { "lockVersion": 1, "entities": { ... } }');
	}
	const { formulas = {} } = value;
	if (!isObject(formulas)) return refuse('"formulas" must be an object');
	for (const [name, entry] of Object.entries(formulas)) {
		if (
			!isObject(entry) ||
			entry.name !== name ||
			typeof entry.version !== "string"
		) {
			return refuse(
				visible(`"formulas.${name}" must be what that formula gave`),
			);
		}
		checkEntryNames(entry as unknown as FormulaCatalogEntry, (reason) =>
			refuse(visible(`in "formulas.${name}", ${reason}`)),
		);
	}
	return {
		file,
		value,
		formulas: formulas as unknown as FormulaLock["formulas"],
	};
}

/** Writes `lock` with `entry` as accepted, or without the formula of a name. */
export function writeLock(
	{ file, value, formulas }: FormulaLock,
	change: FormulaCatalogEntry | string,
): void {
	const next = Object.fromEntries(
		Object.entries({
			...formulas,
			...(typeof change === "string" ? {} : { [change.name]: change }),
		})
			.filter(([name]) => name !== change)
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	);
	const { formulas: _, ...rest } = value;
	const written =
		Object.keys(next).length === 0 ? rest : { ...rest, formulas: next };
	writeFileSync(file, `${JSON.stringify(written, null, "\t")}\n`);
}

/** The entities that apply each formula, in `spec` and the specs it extends, at any depth. */
export function appliedFormulas(
	spec: unknown,
	extended: Extended | undefined,
): ReadonlyMap<string, readonly string[]> {
	const found = new Map<string, string[]>();
	const walk = (one: unknown, held: Extended | undefined) => {
		const entities = isObject(one) ? one.entities : undefined;
		for (const [entity, declared] of Object.entries(
			isObject(entities) ? entities : {},
		)) {
			const list = isObject(declared) ? declared.formulas : undefined;
			for (const entry of Array.isArray(list) ? list : []) {
				const name = String(isObject(entry) ? entry.use : entry);
				const names = found.get(name) ?? [];
				if (!names.includes(entity)) names.push(entity);
				found.set(name, names);
			}
		}
		for (const each of Object.values(held ?? {})) walk(each.spec, each.extends);
	};
	walk(spec, extended);
	return found;
}

let standard: ReadonlyMap<string, FormulaCatalogEntry> | undefined;

/** What the installed formula `name` gives, a standard one or one of a package. */
export function installedEntry(
	name: string,
	options: CodegenOptions,
): FormulaCatalogEntry | undefined {
	standard ??= new Map(
		stdFormulaEntriesOf().map((entry) => [entry.name, entry]),
	);
	return (
		standard.get(name) ?? options.formulas?.find((entry) => entry.name === name)
	);
}

/** An installed formula that is not the one accepted. */
export interface ChangedFormula {
	readonly before: FormulaCatalogEntry;
	readonly after: FormulaCatalogEntry;
	readonly changes: readonly FormulaVersionChange[];
	/** Whether the lock only says less than the package does now, so that nothing is known to differ. */
	readonly untold?: true;
}

/**
 * How the installed `after` differs from `before`, the one accepted;
 * `undefined` when it does not. A standard formula is told by its version
 * alone, which rises when what it gives does; one of a package that changed
 * under the same version is told too. A lock written before afora told
 * something is told as `untold`, which is no reason to refuse it.
 */
export function changedFormula(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	options: CodegenOptions,
): ChangedFormula | undefined {
	const changes = formulaChangesOf(before, after);
	const ofPackage = options.formulas?.includes(after) === true;
	if (before.version !== after.version) return { before, after, changes };
	return ofPackage && changes.length > 0
		? {
				before,
				after,
				changes,
				...(changes.every(({ untold }) => untold === true)
					? { untold: true }
					: {}),
			}
		: undefined;
}

/** `"key scoredAt: was "ratedAt""`. */
export const versionChangeLine = ({
	kind,
	name,
	detail,
}: FormulaVersionChange): string => visible(`${kind} ${name}: ${detail}`);

/** What `check` finds between the formulas a spec applies and its lock. */
export function checkFormulaLock(
	file: string,
	spec: unknown,
	extended: Extended | undefined,
	options: CodegenOptions,
	bin: string,
): { readonly issues: SpecIssue[]; readonly warnings: SpecIssue[] } {
	const issues: SpecIssue[] = [];
	const warnings: SpecIssue[] = [];
	const applied = appliedFormulas(spec, extended);
	if (applied.size === 0) return { issues, warnings };
	let lock: FormulaLock;
	try {
		lock = readLock(file);
	} catch (error) {
		if (!(error instanceof LockRefusal)) throw error;
		return { issues: [issue([], "invalid_lock", error.message)], warnings };
	}
	const shown = basename(file);
	for (const [name, entities] of applied) {
		const after = installedEntry(name, options);
		// One that is not installed is an issue of the spec already.
		if (after === undefined) continue;
		const path = ["entities", String(entities[0]), "formulas"];
		const before = Object.hasOwn(lock.formulas, name)
			? lock.formulas[name]
			: undefined;
		if (before === undefined) {
			warnings.push(
				issue(
					path,
					"formula_not_recorded",
					`${shown} does not have the formula "${name}", so a new version of it would change this application with nothing said. Run ${bin} upgrade-formula ${name} to record ${after.version}.`,
				),
			);
			continue;
		}
		const changed = changedFormula(before, after, options);
		if (changed === undefined) continue;
		const list = changed.changes.map(versionChangeLine).join("; ");
		if (changed.untold) {
			warnings.push(
				issue(
					path,
					"formula_not_recorded",
					visible(
						`${shown} does not say all that the formula "${name}" gives, so a change of it could go unseen: ${list}. Run ${bin} upgrade-formula ${name} to record it.`,
					),
				),
			);
			continue;
		}
		const around = aroundFormula(spec, extended, name);
		issues.push(
			issue(
				path,
				"formula_version_changed",
				visible(
					`The formula "${name}" ${before.version === after.version ? `changed under the same version, ${after.version}` : `is ${after.version}, and ${shown} accepted ${before.version}`}. What changed: ${list || "nothing in what it gives"}. Run ${bin} upgrade-formula ${name} to see it in this application, and accept it.${around.length === 0 ? "" : ` This application has code around it, to compare with the new version: ${around.join("; ")}.`}`,
				),
			),
		);
	}
	return { issues, warnings };
}

/** Records in the lock `file` what `formula`, just added, gives, unless a version of it is accepted already. */
export function recordFormula(
	file: string,
	formula: string,
	options: CodegenOptions,
	{
		say,
		warn,
	}: {
		readonly say: (text: string) => void;
		readonly warn: (text: string) => void;
	},
): void {
	const entry = installedEntry(formula, options);
	if (entry === undefined) return;
	try {
		const lock = readLock(file);
		if (Object.hasOwn(lock.formulas, formula)) return;
		writeLock(lock, entry);
		say(`recorded ${formula} ${entry.version} in ${file}.`);
	} catch (error) {
		if (!(error instanceof LockRefusal)) throw error;
		warn(error.message);
	}
}

/** Takes `formula` out of the lock when no entity of `spec` has it anymore. */
export function forgetFormula(
	file: string,
	formula: string,
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
	{
		say,
		warn,
	}: {
		readonly say: (text: string) => void;
		readonly warn: (text: string) => void;
	},
): void {
	if (appliedFormulas(spec, extended).has(formula)) return;
	try {
		const lock = readLock(file);
		if (!Object.hasOwn(lock.formulas, formula)) return;
		writeLock(lock, formula);
		say(`took ${formula} out of ${file}.`);
	} catch (error) {
		if (!(error instanceof LockRefusal)) throw error;
		warn(error.message);
	}
}

/** The formulas `describe()` tells at another version than `lock` accepted. */
export function lockedFormulas(
	lock: { readonly formulas?: Readonly<Record<string, unknown>> } | undefined,
	description: Parameters<typeof schemaLockOf>[0],
): readonly {
	readonly name: string;
	readonly version: string;
	readonly accepted: string;
}[] {
	const found = new Map<
		string,
		{ name: string; version: string; accepted: string }
	>();
	for (const { formulas = [] } of Object.values(description.entities)) {
		for (const { name, version } of formulas) {
			const entry = lock?.formulas?.[name];
			const accepted = isObject(entry) ? String(entry.version) : version;
			if (accepted !== version) found.set(name, { name, version, accepted });
		}
	}
	return [...found.values()];
}
