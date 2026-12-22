import { listsOf, MAX_LISTS } from "./nested-steps";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** Any one item of a list, and any number of keys: a find gives a row, a list or a page. */
const ITEM = "*";
const DEEP = "**";

/** A key an earlier step set, on a value a name holds or in the row it was read from. */
export interface ChangedKey {
	/** Where the key is: `["post", "ownerId"]`. */
	readonly at: readonly string[];
	/** The key as the step that sets it names it: `$post.ownerId`. */
	readonly key: string;
	/** What it is set to. */
	readonly value: unknown;
	/** What the step runs under, the outer ones first. */
	readonly under: readonly string[];
}

/** What the steps before one did. */
interface Before {
	readonly changed: readonly ChangedKey[];
	/** The keys written to the rows of a repository, which a later find reads. */
	readonly written: readonly (ChangedKey & { readonly to: string })[];
	/** The value a name holds that another name, or a list, holds too. */
	readonly same: ReadonlyMap<string, readonly string[]>;
}

/** The keys a `change` step sets, each with its value, whichever form the step has. */
export function changedBy(step: Json): [key: string, value: unknown][] {
	if (step.change === undefined) return [];
	const { from, keys } = step;
	if (!Array.isArray(keys)) return [[String(step.key), step.value]];
	return keys.map((key) => [
		String(key),
		typeof from === "string"
			? `${from}.${key}`
			: isObject(from) && !Object.hasOwn(from, "expr")
				? from[key]
				: from,
	]);
}

const isReference = (value: unknown): value is string =>
	typeof value === "string" && /^\$[A-Za-z_]/.test(value);

/** Where a reference points, by the first name that holds the value. */
function placeOf(reference: string, same: Before["same"]): readonly string[] {
	const [name = "", ...rest] = reference.slice(1).split(".");
	return [...(same.get(name) ?? [name]), ...rest];
}

/** Whether what is at `place` is, holds or is part of what is at `at`. */
function meets(
	place: readonly string[],
	at: readonly string[],
	deep = false,
): boolean {
	const [first, ...rest] = at;
	if (first === undefined) return true;
	if (first === DEEP) {
		return place.some((_, index) => meets(place.slice(index), rest, true));
	}
	if (place.length === 0) return !deep;
	const [key] = place;
	return (
		(key === first || key === ITEM || first === ITEM) &&
		meets(place.slice(1), rest, deep)
	);
}

/** Where `at` is inside what is at `place`; `undefined` when it is not in it. */
const innerOf = (place: readonly string[], at: readonly string[]) =>
	at.length > place.length && place.every((key, index) => key === at[index])
		? at.slice(place.length)
		: undefined;

const union = <Item>(...lists: (readonly Item[])[]): Item[] => [
	...new Set(lists.flat()),
];

/** Gives the keys set before `step` that `reference` reads; for a name alone, all those of its value. */
export type ChangedBefore = (
	step: Json,
	reference: string,
) => readonly ChangedKey[];

/**
 * What the steps of `implementation` set before each of them. A comparison of
 * a key that an earlier step set says nothing of the row as it was found: it
 * compares what the use case has just put there. `entityOf` gives the entity
 * of a repository, by the name of the dependency.
 */
export function changedKeysOf(
	implementation: unknown,
	entityOf: (dependency: string) => unknown,
): ChangedBefore {
	const befores = new Map<Json, Before>();
	const entityNamed = (dependency: unknown): string =>
		String(entityOf(String(dependency)) ?? dependency);

	const visit = (
		steps: readonly unknown[],
		start: Before,
		within: readonly string[],
		depth: number,
	): Before =>
		steps.reduce<Before>(
			(before, step) =>
				isObject(step) ? after(step, before, within, depth) : before,
			start,
		);

	/** What was done once `step` ran. */
	const after = (
		step: Json,
		start: Before,
		outer: readonly string[],
		depth: number,
	): Before => {
		befores.set(step, start);
		const under =
			step.when === undefined
				? outer
				: [...outer, `when ${JSON.stringify(step.when)}`];
		const nested = afterLists(step, start, under, depth);
		const changed = [...nested.changed];
		const written = [...nested.written];
		const same = new Map(nested.same);

		if (isReference(step.change)) {
			const place = placeOf(step.change, same);
			for (const [key, value] of changedBy(step)) {
				changed.push({
					at: [...place, key],
					key: `${step.change}.${key}`,
					value,
					under,
				});
			}
		}
		if (typeof step.update === "string" && isReference(step.value)) {
			const place = placeOf(step.value, same);
			for (const change of changed) {
				const at = innerOf(place, change.at);
				if (at) written.push({ ...change, at, to: entityNamed(step.update) });
			}
		}
		if (typeof step.patch === "string" && isObject(step.set)) {
			for (const [key, value] of Object.entries(step.set)) {
				written.push({
					at: [key],
					key: `${step.patch}.${key}`,
					value,
					under,
					to: entityNamed(step.patch),
				});
			}
		}
		if (typeof step.as !== "string") return { changed, written, same };

		const { as } = step;
		same.delete(as);
		const held = [
			step.change,
			...(["create", "update", "delete", "restore"].some(
				(kind) => typeof step[kind] === "string",
			)
				? [step.value]
				: []),
		].find(isReference);
		const others = changed.filter(({ at }) => at[0] !== as);
		if (held !== undefined) {
			same.set(as, placeOf(held, nested.same));
			return { changed, written, same };
		}
		if (typeof step.find === "string") {
			const entity = entityNamed(step.find.split(".")[0]);
			for (const { to, ...write } of written) {
				if (to === entity) {
					others.push({ ...write, at: [as, DEEP, ...write.at] });
				}
			}
		}
		if (step.build !== undefined && isObject(step.values)) {
			for (const [key, value] of Object.entries(step.values)) {
				if (!isReference(value)) continue;
				for (const change of reading(value, nested, false)) {
					others.push({ ...change, at: [as, key] });
				}
			}
		}
		return { changed: others, written, same };
	};

	/** What was done once one of the lists of `step` ran, any of them. */
	const afterLists = (
		step: Json,
		start: Before,
		under: readonly string[],
		depth: number,
	): Before => {
		const lists = depth >= MAX_LISTS ? [] : listsOf(step);
		if (lists.length === 0) return start;
		const same = new Map(start.same);
		if (typeof step.item === "string") {
			same.delete(step.item);
			if (isReference(step.each)) {
				same.set(step.item, [...placeOf(step.each, start.same), ITEM]);
			}
		}
		const first: Before = { ...start, same };
		const ends: Before[] = [];
		for (const [path, steps] of lists) {
			const chosen = path[0] === "of" ? [step.cases, path[1]] : step.cases;
			const told =
				step.cases === undefined
					? under
					: [
							...under,
							`case of ${JSON.stringify(chosen)}${path[0] === "of" ? "" : `: ${path[0]}`}`,
						];
			// The steps of a `catch` run after some of its `try`; other lists, alone.
			const from = Object.hasOwn(step, "try") ? (ends[0] ?? first) : first;
			ends.push(visit(steps, from, told, depth + 1));
		}
		return {
			changed: union(start.changed, ...ends.map((end) => end.changed)),
			written: union(start.written, ...ends.map((end) => end.written)),
			same: new Map([first, ...ends].flatMap((end) => [...end.same])),
		};
	};

	visit(
		isObject(implementation) && Array.isArray(implementation.steps)
			? implementation.steps
			: [],
		{ changed: [], written: [], same: new Map() },
		[],
		0,
	);
	return (step, reference) => {
		const before = befores.get(step);
		return before === undefined || !isReference(reference)
			? []
			: reading(reference, before, true);
	};
}

/** The changes `reference` reads after `before`; of a whole name, only with `whole`. */
function reading(
	reference: string,
	{ changed, same }: Before,
	whole: boolean,
): readonly ChangedKey[] {
	if (changed.length === 0) return changed;
	const alone = !reference.includes(".");
	const place = placeOf(reference, same);
	return changed.filter(({ at }) =>
		alone
			? whole && meets(place, at.includes(DEEP) ? at.slice(0, 1) : at)
			: meets(place, at),
	);
}
