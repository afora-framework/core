/**
 * Writes what a formula gives an entity as declarations of the spec (#688),
 * from the complete spec: the application stays the same, and what is written
 * is the author's from then on.
 */
import { checkSpec } from "./check";
import { completeSpec } from "./complete";
import { aroundPartsOf, entryAround } from "./formula-around";
import { installedFormulas } from "./formula-installed";
import { entityOfRepository } from "./formula-parts";
import { expansionOf, type ServedOperation } from "./formulas";
import { normalizeComplete } from "./normalize";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec, Spec } from "./spec/types";

type Json = Record<string, unknown>;

/** What to eject. */
export interface EjectRequest {
	readonly formula: string;
	readonly entity: string;
	/** One part of the formula, the rest of which stays. */
	readonly only?: string;
}

/** An ejected spec, and what was written in it. */
export interface Ejected {
	readonly spec: Json;
	/** The collections and names of the declarations that changed or are new. */
	readonly changed: readonly (readonly [collection: string, name: string])[];
	/** What is now written out: keys of plugins, use cases and indexes. */
	readonly written: readonly string[];
	/** What the resources of a spec that extends this one no longer get: a use case, or a standard operation with the options it had. */
	readonly lost: readonly string[];
}

const plain = (value: unknown): Json => (isObject(value) ? value : {});
const ACTIONS = ["create", "get", "list", "update", "delete"];

/** The object at `key` of `holder`, made when it is not there. */
function held(holder: Json, key: string): Json {
	if (!isObject(holder[key])) holder[key] = {};
	return holder[key] as Json;
}

const nameOf = (entry: unknown): unknown =>
	isObject(entry) ? entry.use : entry;

/** `entry` of `formulas` without the parts `names` too. */
function withoutParts(entry: unknown, names: readonly string[]): Json {
	const { without, ...rest } = isObject(entry) ? entry : { use: entry };
	return {
		...rest,
		without: [
			...new Set([
				...(Array.isArray(without) ? (without as string[]) : []),
				...names,
			]),
		],
	} as Json;
}

interface Complete {
	readonly spec: unknown;
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}

/** Whether two complete specs say the same, whoever gave it. */
export const sameButOrigins = (one: Complete, other: Complete): boolean =>
	bare(one) === bare(other);

/** A complete spec with nothing of who gave what, to compare two. */
function bare(complete: Complete): string {
	const spec = structuredClone(
		normalizeComplete(complete.spec as Spec, complete.extended),
	) as unknown as Json;
	for (const entity of Object.values(plain(spec.entities)) as Json[]) {
		delete entity.formulas;
		if (Array.isArray(entity.plugins)) entity.plugins.sort();
	}
	for (const command of Object.values(plain(spec.commands)) as Json[]) {
		delete command.resources;
	}
	const sorted = (value: unknown): unknown =>
		Array.isArray(value)
			? value.map(sorted)
			: isObject(value)
				? Object.fromEntries(
						Object.keys(value)
							.sort()
							.map((key) => [key, sorted(value[key])]),
					)
				: value;
	return JSON.stringify(sorted(spec));
}

/**
 * `given`, a valid spec as it is written, with `formula` of `entity`, or one
 * part of it, written out; a text says why it cannot be. What is written is
 * never another application: one that would differ is refused.
 */
export function ejectFormula(
	given: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
	{ formula, entity, only }: EjectRequest,
	options: CodegenOptions = {},
): Ejected | string {
	const complete = completeSpec(given, extended, options);
	const whole = complete.spec as unknown as Json;
	const spec = structuredClone(given) as unknown as Json;
	const declared = plain(spec.entities)[entity];
	const expansion = expansionOf(complete.spec as object);
	const plan = expansion?.plans.get(entity);
	const listed =
		isObject(declared) && Array.isArray(declared.formulas)
			? declared.formulas
			: [];
	if (!isObject(declared)) {
		return `The spec declares no entity "${entity}". One of a spec it extends is changed there.`;
	}
	if (!plan || !listed.some((entry) => nameOf(entry) === formula)) {
		return `"${entity}" has no formula "${formula}"${listed.length > 0 ? `: it has ${listed.map(nameOf).join(", ")}` : ""}.`;
	}
	const parts = plan.parts.filter(({ origin }) => origin.formula === formula);
	const names = parts.map(({ name }) => name);
	if (only !== undefined && !names.includes(only)) {
		return `"${only}" is not a part of "${formula}"${names.length === 0 ? "" : `: ${names.join(", ")}`}.`;
	}
	const ejected = parts.filter(({ name }) => (only ?? name) === name);
	const code = ejected.find(
		({ kind }) => !["useCase", "operation", "index"].includes(kind),
	);
	if (code !== undefined) {
		return code.kind === "job" || code.kind === "subscription"
			? `eject does not write out the ${code.kind} "${code.name}" of "${formula}": write it in "${code.kind}s" first, then leave it out of the formula with "without": ["${code.name}"].`
			: `The ${code.kind === "events" ? "events" : `${code.kind} "${code.name}"`} of "${formula}" ${code.kind === "events" ? "are" : "is"} code, which a spec cannot hold: leave ${code.kind === "events" ? 'them out with "without": ["events"]' : `it out with "without": ["${code.name}"]`} first, or keep the formula.`;
	}

	const entry = listed.find((each) => nameOf(each) === formula);
	const around = aroundPartsOf(entry).filter((part) =>
		ejected.some(({ name }) => name === part),
	);
	if (around.length > 0) {
		return `"${formula}" has code around ${around.map((part) => `"${part}"`).join(", ")} (${entryAround(entry).join("; ")}), which eject cannot join with what it writes. Take it out of "replace", "before" and "after" first, then add what it did to the use case that eject writes; or leave a replaced part out with "without", and declare the use case that replaces it in "useCases".`;
	}

	const { drops = [], upgrade } = installedFormulas().formulas[formula] ?? {};
	if (only === undefined && upgrade !== undefined) {
		return `The "upgrade" of "${formula}", which reads the rows of its earlier versions, is code, which a spec cannot hold.`;
	}

	const changed = new Map<string, readonly [string, string]>();
	const change = (collection: string, name: string): Json => {
		changed.set(`${collection}.${name}`, [collection, name]);
		return held(held(spec, collection), name);
	};
	const written: string[] = [];
	/** The parts of each formula that are now written by hand. */
	const left = new Map<string, Set<string>>();
	const leave = (from: string, part: string): void => {
		left.set(from, (left.get(from) ?? new Set()).add(part));
	};
	if (only !== undefined) leave(formula, only);

	const useCaseOf = ({ useCase }: ServedOperation): Json =>
		plain(plain(whole.useCases)[useCase]);
	const served = (expansion?.served ?? []).filter(
		({ repository }) => entityOfRepository(whole, repository) === entity,
	);
	const moved = served.filter((place) =>
		ejected.some((part) =>
			part.kind === "useCase"
				? place.part === part.name &&
					place.origins.some((origin) => origin.formula === formula)
				: part.kind === "operation" && useCaseOf(place).generic === part.name,
		),
	);
	const kept = moved.find((place) => place.around !== undefined);
	if (kept !== undefined) {
		return `"${kept.part}" of "${kept.origins[0]?.formula}" has code around it, and "${formula}" adds to it: eject cannot join the two. Take it out of "replace", "before" and "after" first.`;
	}
	for (const place of moved) {
		const { command, operation, part, useCase, repository, origins } = place;
		const useCases = held(spec, "useCases");
		useCases[useCase] = structuredClone(useCaseOf(place));
		changed.set(`useCases.${useCase}`, ["useCases", useCase]);
		if (!written.includes(useCase)) written.push(useCase);
		const holder = change("commands", command);
		held(holder, "useCases")[operation] = useCase;
		const resources = held(holder, "resources");
		const resource = held(resources, repository);
		if (ACTIONS.includes(part)) {
			resource.actions = (
				Array.isArray(resource.actions) ? resource.actions : ACTIONS
			).filter((action) => action !== part);
		} else {
			// The formula that makes it no longer does, whichever adds to it.
			const maker = origins[0]?.formula;
			if (maker !== undefined && maker !== formula) leave(maker, part);
		}
		for (const key of ["access", "names"]) {
			if (!isObject(resource[key])) continue;
			const entries = resource[key] as Json;
			if (Object.hasOwn(entries, part)) delete entries[part];
			if (Object.keys(entries).length === 0) delete resource[key];
		}
		const stays = served.some(
			(other) =>
				other.command === command &&
				other.repository === repository &&
				!moved.includes(other),
		);
		if (!stays) delete resources[repository];
		if (Object.keys(resources).length === 0) delete holder.resources;
	}

	for (const part of ejected) {
		if (part.kind !== "index") continue;
		for (const [repository, { entity: of }] of Object.entries(
			plain(spec.repositories),
		) as [string, Json][]) {
			if (of !== entity) continue;
			const indexes = held(change("repositories", repository), "indexes");
			indexes[part.name] = structuredClone(
				plain(plain(plain(whole.repositories)[repository]).indexes)[part.name],
			);
			written.push(`${repository}.${part.name}`);
		}
	}

	const next = change("entities", entity);
	const formulas = listed.flatMap((entry) => {
		const name = String(nameOf(entry));
		if (name === formula && only === undefined) return [];
		const out = left.get(name);
		return [out === undefined ? entry : withoutParts(entry, [...out])];
	});
	if (formulas.length > 0) next.formulas = formulas;
	else delete next.formulas;
	if (only === undefined) {
		const plugins = Object.entries(plan.plugins)
			.filter(([, origin]) => origin.formula === formula)
			.map(([plugin]) => plugin);
		if (plugins.length > 0) {
			const own = Array.isArray(next.plugins) ? next.plugins : [];
			const added = plugins.filter((plugin) => !own.includes(plugin));
			next.plugins = [...own, ...added];
			written.unshift(...added);
		}
	}

	const checked = checkSpec(spec, extended, options);
	const [problem] = checked.issues;
	if (problem !== undefined) {
		return `Written out, the spec would not be valid: ${problem.path.join(".")}: ${problem.message}`;
	}
	if (
		!sameButOrigins(
			completeSpec(spec as unknown as Spec, extended, options),
			complete,
		)
	) {
		return `Written out, "${formula}" would not give "${entity}" the same as before, so it stays.`;
	}
	if (
		only === undefined &&
		drops.length > 0 &&
		next.schemaVersion === undefined
	) {
		// The formula read the rows that still have these; a version does now.
		next.schemaVersion = 1;
		written.push("schemaVersion");
	}
	const lost = new Set([
		...ejected.flatMap(({ kind, name, value }) =>
			kind === "useCase"
				? [name]
				: kind === "operation"
					? [`${name} (${Object.keys(plain(value)).join(", ")})`]
					: [],
		),
		// With the use cases of other formulas that are written out too.
		...[...left.values()].flatMap((names) => [...names]),
	]);
	return {
		spec,
		changed: [...changed.values()],
		written,
		lost: [...lost],
	};
}
