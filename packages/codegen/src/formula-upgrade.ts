/** `upgrade-formula` (#689): what the installed version of a formula changes in an application, and accepting it. */

import {
	accessChangesOf,
	type FormulaCatalogEntry,
	type FormulaVersionChange,
	formulaChangesOf,
} from "@afora/core/experimental";
import { checkSpec } from "./check";
import { type ApiChange, diffApi } from "./diff";
import { aroundFormula } from "./formula-around";
import {
	type CommandTools,
	DEFAULT_SPEC,
	specOf,
	taken,
} from "./formula-command";
import { visible } from "./formula-data";
import {
	appliedFormulas,
	changedFormula,
	installedEntry,
	LockRefusal,
	lockFileOf,
	readLock,
	versionChangeLine,
	writeLock,
} from "./formula-lock";
import { replayed } from "./formula-packages";
import type { CodegenOptions, ResolvedSpec, Spec } from "./spec/types";

/** What a version changes, in the formula and in the application that applies it. */
interface FormulaUpgradePreview {
	readonly formula: string;
	readonly from: string;
	readonly to: string;
	/** What changes in the API, those that let more through first, as `afora diff` tells it. */
	readonly api: readonly ApiChange[];
	/** What changes in the formula itself. */
	readonly changes: readonly FormulaVersionChange[];
	/** What this application has in the place of its parts, or around them, to compare with the new version. */
	readonly around?: readonly string[];
	/** Why `api` says nothing. */
	readonly notCompared?: string;
	/** What changes in the access of its parts, when `api` cannot say it. */
	readonly access?: readonly string[];
}

/** What lets more through, or may, between the parts of two versions. */
function accessLines(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
): readonly string[] {
	return (["useCases", "operations"] as const).flatMap((kind) => {
		const old = before.gives?.[kind] ?? {};
		return Object.entries(after.gives?.[kind] ?? {}).flatMap(([name, part]) => {
			if (!Object.hasOwn(old, name)) return [];
			const was = old[name] as { readonly access?: unknown };
			return accessChangesOf(
				was.access,
				(part as { readonly access?: unknown }).access,
			).flatMap(({ effect, detail }) =>
				effect === "stronger"
					? []
					: [
							`! ${effect.toUpperCase()}: ${kind === "useCases" ? "useCase" : "operation"} ${name}: ${detail}`,
						],
			);
		});
	});
}

/** The earlier versions of the formulas that come from where `entry` does, which share its plugins. */
const besideIn = (
	entry: FormulaCatalogEntry,
	accepted: Readonly<Record<string, FormulaCatalogEntry>>,
	applied: ReadonlyMap<string, unknown>,
	installed: readonly FormulaCatalogEntry[],
): readonly FormulaCatalogEntry[] =>
	installed.flatMap((each) => {
		if (each.module !== entry.module || each.export !== entry.export) {
			return [each];
		}
		const was = Object.hasOwn(accepted, each.name)
			? accepted[each.name]
			: undefined;
		// One nobody applies says nothing here, and may not agree with it.
		return was !== undefined ? [was] : applied.has(each.name) ? [each] : [];
	});

/**
 * What `after`, the installed version of a formula, changes in `spec` against
 * `before`, the accepted one, with the other formulas as they are installed,
 * and those of the same package as they were accepted when they share a plugin.
 */
function previewUpgrade(
	spec: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	accepted: Readonly<Record<string, FormulaCatalogEntry>>,
	options: CodegenOptions = {},
): FormulaUpgradePreview {
	const around = aroundFormula(spec, extended, after.name);
	const base = {
		...(around.length === 0 ? {} : { around }),
		formula: after.name,
		from: before.version,
		to: after.version,
		changes: formulaChangesOf(before, after),
	};
	const others = (options.formulas ?? []).filter(
		({ name }) => name !== before.name,
	);
	const withOthers = (beside: readonly FormulaCatalogEntry[]) => ({
		...options,
		formulas: replayed([...beside, before]),
	});
	let old: CodegenOptions = withOthers(others);
	const side = { value: spec, extended };
	let [refused] = checkSpec(spec, extended, old).issues;
	if (refused !== undefined) {
		const applied = appliedFormulas(spec, extended);
		old = withOthers(besideIn(before, accepted, applied, others));
		[refused] = checkSpec(spec, extended, old).issues;
	}
	const now = checkSpec(spec, extended, options).issues[0];
	const problem = refused ?? now;
	if (problem !== undefined) {
		return {
			...base,
			api: [],
			access: accessLines(before, after),
			notCompared: `The routes and the access were not compared: with ${refused === undefined ? after.version : before.version} the spec is not valid, ${problem.path.join(".")}: ${problem.message}`,
		};
	}
	return {
		...base,
		api: diffApi({ ...side, options: old }, side, options).changes,
	};
}

/** The changes a reader sees in the API already, when it was compared. */
const IN_API = ["useCase", "operation"];

/** `preview` as text: what lets more through, the rows, then the rest. */
function upgradeText({
	formula,
	from,
	to,
	api,
	changes,
	notCompared,
	around = [],
	access = [],
}: FormulaUpgradePreview): string {
	const lines = api
		.filter(({ effect }) => effect === "weaker" || effect === "unknown")
		.map(
			({ effect, name, detail }) =>
				`! ${effect === "weaker" ? "WEAKER" : "UNKNOWN"}: ${name}: ${detail}`,
		);
	lines.push(...access);
	for (const { unreadable } of changes) {
		if (unreadable !== undefined) lines.push(`! ROWS: ${unreadable}`);
	}
	for (const line of around) {
		lines.push(`! AROUND: ${line}: compare it with ${to}`);
	}
	if (lines.length > 0) lines.push("");
	lines.push(
		from === to
			? `${formula} ${to} changed under the same version:`
			: `${formula} ${from} -> ${to}:`,
	);
	const rest = changes.filter(
		({ kind, detail }) =>
			notCompared !== undefined ||
			!IN_API.includes(kind) ||
			// The API says that a route changed, and not to what.
			detail.startsWith("route: "),
	);
	const others = api.filter(
		({ effect }) => effect !== "weaker" && effect !== "unknown",
	);
	for (const change of [
		...rest.filter(({ kind }) => kind === "key"),
		...rest.filter(({ kind }) => kind !== "key"),
	]) {
		lines.push(
			`  ${versionChangeLine(change)}${change.breaking ? " (breaking)" : ""}`,
		);
	}
	for (const { effect, name, detail } of others) {
		lines.push(`  ${effect} ${name}: ${detail}`);
	}
	if (changes.length === 0 && api.length === 0) {
		lines.push("  nothing in what it gives");
	}
	if (changes.some(({ kind }) => kind === "key")) {
		lines.push(
			"",
			"Rows already stored are brought to these keys as they are read, and app.migrate writes them so. In a database with columns, change those of the formula with a migration of your own first.",
		);
	}
	if (notCompared !== undefined) lines.push("", notCompared);
	return `${lines.map(visible).join("\n")}\n`;
}

/** `upgrade-formula`: 0 once accepted or with nothing to accept, 1 when not, 2 for a command used wrongly. */
export async function upgradeCommand(
	args: string[],
	tools: CommandTools,
): Promise<number> {
	const { bin, flag, print, say, warn } = tools;
	const format = flag(args, "--format") ?? "text";
	const given = flag(args, "--lock");
	const dry = taken(args, "--dry");
	const yes = taken(args, "--yes");
	const imports = tools.imports(args);
	const { options, issues } = await tools.catalogs(args);
	const [formula, target = DEFAULT_SPEC, ...rest] = args;
	if (
		formula === undefined ||
		rest.length > 0 ||
		(format !== "text" && format !== "json") ||
		(dry && yes)
	) {
		warn(
			`upgrade-formula needs <formula>, --format text|json, and one of --dry and --yes at most.\n\n${tools.usage()}`,
		);
		return 2;
	}
	if (issues.length > 0) {
		tools.report(issues);
		return 1;
	}
	const loaded = await specOf(
		target,
		"upgrade-formula",
		options,
		imports,
		tools,
	);
	if (loaded === undefined) return 1;
	const applied = appliedFormulas(loaded.spec, loaded.extended);
	const after = installedEntry(formula, options);
	if (!applied.has(formula) || after === undefined) {
		warn(
			applied.has(formula)
				? `"${formula}" is not a standard formula, nor one of a package of the project.`
				: `No entity has the formula "${formula}"${applied.size === 0 ? "" : `: they have ${[...applied.keys()].join(", ")}`}.`,
		);
		return 1;
	}
	const file = lockFileOf(target, given);
	let lock: ReturnType<typeof readLock>;
	try {
		lock = readLock(file);
	} catch (error) {
		if (!(error instanceof LockRefusal)) throw error;
		warn(error.message);
		return 1;
	}
	const before = Object.hasOwn(lock.formulas, formula)
		? lock.formulas[formula]
		: undefined;
	const text = format === "text";
	const preview =
		before && changedFormula(before, after, options)
			? previewUpgrade(
					loaded.spec,
					loaded.extended,
					before,
					after,
					lock.formulas,
					options,
				)
			: undefined;
	const done = (written: boolean) => {
		if (text) return;
		print(
			`${JSON.stringify({ written, formula, to: after.version, ...preview }, null, "\t")}\n`,
		);
	};
	if (before !== undefined && preview === undefined) {
		done(false);
		if (text) say(`"${formula}" is ${after.version}, as ${file} has it.`);
		return 0;
	}
	if (text) {
		print(
			preview === undefined
				? `${file} does not have "${formula}" yet: there is no version to compare ${after.version} with.\n`
				: upgradeText(preview),
		);
	}
	const invalid = checkSpec(loaded.spec, loaded.extended, options).issues;
	if (invalid.length > 0) {
		done(false);
		if (text) {
			tools.report(invalid);
			warn(
				`Not accepted: with "${formula}" ${after.version} the spec is not valid. Change it, then run this again.`,
			);
		}
		return 1;
	}
	if (dry) {
		done(false);
		if (text) say("Nothing was written (--dry).");
		return 0;
	}
	const question =
		preview === undefined
			? `Record ${formula} ${after.version} in ${file}?`
			: `Accept ${formula} ${after.version}?`;
	if (!yes && !(text && (await tools.confirm?.(question)))) {
		done(false);
		if (text) warn("Nothing was written: pass --yes to accept it.");
		return 1;
	}
	// The lock as it is now: the person had time to change it.
	writeLock(readLock(file), after);
	done(true);
	if (text) {
		say(`recorded ${formula} ${after.version} in ${file}.`);
		if (preview !== undefined && !target.includes("#")) {
			say(`Run ${bin} generate to write the code.`);
		}
	}
	return 0;
}
