/** `remove` (#689): takes a formula out of an entity, says what goes and what stays, and keeps the stored rows readable. */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { recordPlugin } from "./catalog";
import { checkSpec } from "./check";
import { completeSpec } from "./complete";
import { type ApiChange, diffApi } from "./diff";
import { entryAround } from "./formula-around";
import {
	type CommandTools,
	DEFAULT_SPEC,
	specOf,
	taken,
} from "./formula-command";
import { visible } from "./formula-data";
import { extendersOf } from "./formula-extenders";
import { installedFormulas } from "./formula-installed";
import { forgetFormula, lockFileOf } from "./formula-lock";
import { entityOfRepository, givenPartsOf } from "./formula-parts";
import { expansionOf } from "./formulas";
import { JsonRefusal, withJsonValue } from "./json-edit";
import { lineDiff } from "./remotes";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec, Spec } from "./spec/types";

type Json = Record<string, unknown>;

/** What to take out. */
export interface RemoveRequest {
	readonly formula: string;
	readonly entity: string;
	/** Takes its keys out too, which stay otherwise. */
	readonly dropKeys?: boolean;
}

/** A spec without the formula, and what that means. */
export interface Removed {
	readonly spec: Json;
	/** The collections and names of the declarations that changed. */
	readonly changed: readonly (readonly [collection: string, name: string])[];
	/** What is no longer there, in words: use cases with their routes, options, indexes, keys. */
	readonly gone: readonly string[];
	/** What is still there. */
	readonly stays: readonly string[];
	/** What the author has to look at, or do first. */
	readonly notes: readonly string[];
	/** What changes in the API, those that let more through first. */
	readonly api: readonly ApiChange[];
}

const plain = (value: unknown): Json => (isObject(value) ? value : {});
const nameOf = (entry: unknown): unknown =>
	isObject(entry) ? entry.use : entry;
const quoted = (names: readonly string[]): string =>
	names.map((name) => `"${name}"`).join(", ");

/** The name of a use case plugin, given by name or itself. */
const makerOf = (plugin: unknown): string =>
	typeof plugin === "string"
		? plugin
		: String((plugin as { readonly name: unknown }).name);

/** The record plugins of the entity `name` of a complete spec, those of its formulas included. */
const pluginsOf = (spec: unknown, name: string): readonly string[] => {
	const { plugins } = plain(plain(plain(spec).entities)[name]);
	return Array.isArray(plugins) ? plugins.map(String) : [];
};

/**
 * `given`, a valid spec as it is written, without `formula` in `entity`. Its
 * use cases, options, indexes and code go; the record plugins it applied, with
 * their keys and the data in them, stay unless `dropKeys`. A text says why it
 * cannot be taken out: what is left would not be valid.
 */
export function removeFormula(
	given: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
	{ formula, entity, dropKeys = false }: RemoveRequest,
	options: CodegenOptions = {},
): Removed | string {
	const complete = completeSpec(given, extended, options);
	const spec = structuredClone(given) as unknown as Json;
	const declared = plain(spec.entities)[entity];
	const expansion = expansionOf(complete.spec as object);
	const plan = expansion?.plans.get(entity);
	if (!isObject(declared)) {
		return `The spec declares no entity "${entity}". One of a spec it extends is changed there.`;
	}
	const listed = Array.isArray(declared.formulas) ? declared.formulas : [];
	if (!plan || !listed.some((entry) => nameOf(entry) === formula)) {
		return `"${entity}" has no formula "${formula}"${listed.length > 0 ? `: it has ${listed.map(nameOf).join(", ")}` : ""}.`;
	}
	const made = installedFormulas().formulas[formula] as
		| { readonly drops?: readonly string[]; readonly upgrade?: unknown }
		| undefined;
	const from = installedFormulas().exports.get(formula)?.module;
	const parts = givenPartsOf(complete.spec as object, entity).filter(
		({ origin }) => origin.formula === formula,
	);

	// What the author wrote in the resources for the use cases that go.
	const changed: (readonly [string, string])[] = [["entities", entity]];
	const gone = new Set(
		plan.parts.flatMap(({ kind, name, origin }) =>
			kind === "useCase" && origin.formula === formula ? [name] : [],
		),
	);
	for (const [command, held] of Object.entries(plain(spec.commands))) {
		const { resources } = plain(held);
		if (!isObject(resources)) continue;
		for (const [repository, resource] of Object.entries(resources)) {
			const at = [complete.spec, ...specsOf(extended)].find((one) =>
				Object.hasOwn(plain(plain(one).repositories), repository),
			);
			if (
				!isObject(resource) ||
				entityOfRepository(plain(at), repository) !== entity
			) {
				continue;
			}
			for (const key of ["access", "names"]) {
				const entries = resource[key];
				if (!isObject(entries)) continue;
				for (const part of gone) delete entries[part];
				if (Object.keys(entries).length === 0) delete resource[key];
			}
			const left = expansion?.served.some(
				(place) =>
					place.command === command &&
					place.repository === repository &&
					!gone.has(place.part),
			);
			if (!left) delete resources[repository];
			changed.push(["commands", command]);
		}
		if (Object.keys(resources).length === 0) delete plain(held).resources;
	}

	const formulas = listed.filter((entry) => nameOf(entry) !== formula);
	if (formulas.length > 0) declared.formulas = formulas;
	else delete declared.formulas;
	const applied = Object.entries(plan.plugins).flatMap(([plugin, origin]) =>
		origin.formula === formula ? [plugin] : [],
	);
	const own = Array.isArray(declared.plugins) ? declared.plugins : [];
	if (!dropKeys) {
		const kept = applied.filter((plugin) => !own.includes(plugin));
		if (kept.length > 0) declared.plugins = [...own, ...kept];
	}

	const next = completeSpec(spec as unknown as Spec, extended, options);
	const still = pluginsOf(next.spec, entity);
	const keysOf = (plugins: readonly string[]) =>
		plugins.flatMap((name) => recordPlugin(name)?.keys ?? []);
	const lost = keysOf(applied.filter((plugin) => !still.includes(plugin)));
	const kept = keysOf(applied.filter((plugin) => still.includes(plugin)));
	const drops = made?.drops ?? [];
	const notes: string[] = [];
	if (lost.length + drops.length > 0 && declared.schemaVersion === undefined) {
		// With a version, a row is read without the keys nothing declares.
		declared.schemaVersion = 1;
		notes.push(
			`"${entity}" has a "schemaVersion" now, so that the rows that still have ${quoted([...lost, ...drops])} are read without it. A row holds its version in the key "$v": in a database with columns, app.migrate({ mode: "apply" }) adds it.`,
		);
	}
	if (lost.length > 0) {
		notes.push(
			`The data in ${quoted(lost)} is still stored, and nothing reads it. Where rows are documents, app.migrate({ mode: "apply", destructive: true }) removes it.`,
			`In a database with columns (SQLite, Postgres), no command of afora touches the columns of ${quoted(lost)}: the values stay in them, and come back if the formula is applied again, and one that is NOT NULL refuses every new row. Before you deploy this, drop them in a migration of your own (ALTER TABLE ... DROP COLUMN ...), or take NOT NULL out of them to keep the values.`,
		);
	}
	if (made?.upgrade !== undefined) {
		notes.push(
			`The "upgrade" of "${formula}", which reads the rows of its earlier versions, is code and goes with it: run app.migrate({ mode: "apply" }) before this, so that every row is in the shape of today.`,
		);
	}
	const code = parts.filter(({ kind }) =>
		["event", "job", "subscription", "view"].includes(kind),
	);
	if (code.length > 0) {
		notes.push(
			`Nothing takes the place of ${code.map(({ kind, name }) => (name === "events" ? "its events" : `the ${kind} "${name}"`)).join(", ")}.`,
		);
	}
	const around = entryAround(listed.find((entry) => nameOf(entry) === formula));
	if (around.length > 0) {
		notes.push(
			`What it had around its use cases no longer runs (${around.join("; ")}): the files and the use cases stay, to delete by hand.`,
		);
	}
	const makers = new Set(
		plan.parts.flatMap(({ kind, name, value }) =>
			kind === "useCase" && gone.has(name)
				? [makerOf((value as { readonly plugin: unknown }).plugin)]
				: [],
		),
	);
	const written = Object.entries(plain(spec.useCases)).flatMap(
		([name, useCase]) =>
			makers.has(String(plain(useCase).generic)) ? [name] : [],
	);
	if (written.length > 0) {
		notes.push(
			`The spec declares ${quoted(written)} itself, made as a use case of the formula: ${written.length === 1 ? "it stays, with its route" : "they stay, with their routes"}.`,
		);
	}
	if (from !== undefined && (kept.length > 0 || written.length > 0)) {
		notes.push(
			`${from} stays a dependency: what is kept is made by its code. ${kept.length > 0 ? "Its next version may change those keys, and `check` does not tell: the lock no longer has the formula. " : ""}${kept.length > 0 ? "Pass --drop-keys to take its keys out too." : ""}`.trim(),
		);
	}

	const checked = checkSpec(spec as unknown as Spec, extended, options);
	const [problem] = checked.issues;
	if (problem !== undefined) {
		return `Without "${formula}" the spec would not be valid, so it stays: ${problem.path.join(".")}: ${problem.message}`;
	}
	return {
		spec,
		changed,
		gone: [
			...parts
				.filter(({ kind }) => kind !== "key")
				.map(({ kind, name, route, value }) =>
					kind === "useCase"
						? `use case ${name}${route === undefined ? "" : `: ${route}`}`
						: kind === "operation"
							? `on ${name}: ${Object.keys(plain(value)).join(", ")}`
							: `${kind} ${name}`,
				),
			...lost.map((key) => `key ${key}`),
		],
		stays: kept.map((key) => `key ${key}, and its data`),
		notes,
		api: diffApi(
			{ value: given, extended },
			{ value: spec, extended },
			options,
		).changes.filter(
			({ detail }) => detail !== "formula removed" || parts.length === 0,
		),
	};
}

const specsOf = (
	extended: Readonly<Record<string, ResolvedSpec>> | undefined,
): readonly unknown[] =>
	Object.values(extended ?? {}).flatMap((one) => [
		one.spec,
		...specsOf(one.extends),
	]);

/** `removed` as text: what lets more through, then what goes and what stays. */
function removedText(
	{ formula, entity }: RemoveRequest,
	{ gone, stays, notes, api }: Removed,
): string {
	const lines = api
		.filter(({ effect }) => effect === "weaker" || effect === "unknown")
		.map(
			({ effect, name, detail }) =>
				`! ${effect === "weaker" ? "WEAKER" : "UNKNOWN"}: ${name}: ${detail}`,
		);
	if (lines.length > 0) lines.push("");
	lines.push(`Without ${formula}, "${entity}" loses:`);
	lines.push(
		...(gone.length === 0 ? ["nothing"] : gone).map((it) => `  ${it}`),
	);
	lines.push("It keeps:");
	lines.push(
		...(stays.length === 0 ? ["nothing of the formula"] : stays).map(
			(it) => `  ${it}`,
		),
	);
	if (notes.length > 0) lines.push("", ...notes);
	return `${lines.map(visible).join("\n")}\n`;
}

/** `remove`: the exit codes of `add`. */
export async function removeCommand(
	args: string[],
	tools: CommandTools,
): Promise<number> {
	const { bin, flag, print, say, warn } = tools;
	const entity = flag(args, "--from");
	const given = flag(args, "--lock");
	const dropKeys = taken(args, "--drop-keys");
	const dry = taken(args, "--dry");
	const yes = taken(args, "--yes");
	const imports = tools.imports(args);
	const { options, issues: refused } = await tools.catalogs(args);
	const [formula, target = DEFAULT_SPEC, ...rest] = args;
	if (
		formula === undefined ||
		entity === undefined ||
		rest.length > 0 ||
		(dry && yes)
	) {
		warn(
			`remove needs <formula> --from <Entity>, and one of --dry and --yes at most.\n\n${tools.usage()}`,
		);
		return 2;
	}
	const loaded = await specOf(target, "remove", options, imports, tools);
	if (loaded === undefined) return 1;
	const { spec, extended } = loaded;
	const issues = [...refused, ...checkSpec(spec, extended, options).issues];
	if (issues.length > 0) {
		tools.report(issues);
		return 1;
	}
	const request = { formula, entity, dropKeys };
	const removed = removeFormula(spec, extended, request, options);
	if (typeof removed === "string") {
		warn(removed);
		return 1;
	}
	print(removedText(request, removed));

	if (target.includes("#")) {
		const { plugins = [], schemaVersion } = plain(
			plain(removed.spec.entities)[entity],
		);
		print(
			`\nIn the options of the entity "${entity}", take "${formula}" out of "formulas". Then it has plugins: ${JSON.stringify(plugins)}${schemaVersion === undefined ? "" : `, and schemaVersion: ${JSON.stringify(schemaVersion)}`}. Take the accesses and the names of its use cases out of resourceOf too.\n`,
		);
		say(
			"The application is in TypeScript: write it there. Nothing was written.",
		);
		return 0;
	}

	const file = resolve(target);
	const text = readFileSync(file, "utf8");
	let edited = text;
	try {
		for (const [collection, name] of removed.changed) {
			edited = withJsonValue(
				edited,
				[collection, name],
				plain(removed.spec[collection])[name],
			);
		}
	} catch (error) {
		if (!(error instanceof JsonRefusal)) throw error;
		warn(`${target} cannot be edited: ${error.message}.`);
		return 1;
	}
	print(`\n${lineDiff(target, text, edited, "without the formula")}`);
	const extenders = await extendersOf(
		file,
		removed.spec as unknown as Spec,
		options,
	);
	for (const { path, changes, unread } of extenders.found) {
		if (unread !== undefined) warn(`${path} was not compared: ${unread}.`);
		else if (changes.length > 0) {
			warn(`${path}, which extends this one, changes too:`);
			for (const change of changes) warn(`  ${change}`);
		}
	}
	if (extenders.partial) {
		warn(`${extenders.root} has too many directories: not all were read.`);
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
	say(`wrote ${target}. Run ${bin} generate to write the code.`);
	forgetFormula(
		lockFileOf(target, given),
		formula,
		removed.spec,
		extended,
		tools,
	);
	return 0;
}
