import { MANY_KINDS, manyOf } from "./many-kinds";
import { everyStepOf, listsOf, MAX_LISTS } from "./nested-steps";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** Any one item of a list, and any number of keys: a find gives a row, a list or a page. */
const ITEM = "*";
const DEEP = "**";
/** Any place at all, for a key whose place is no longer told: more is read as set, and never less. */
const SOMEWHERE = "***";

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
	/** Whether a `build` gave it to a value not stored yet, which is no row that was found. */
	readonly built?: true;
	/** The entity of a `build` that copied it from the row its `id` is of, which it leaves as it was. */
	readonly kept?: string;
}

/** A key written to the rows of an entity. */
export interface WrittenKey extends ChangedKey {
	readonly to: string;
}

/** Gives a declaration of the spec, a repository or a use case, by its name. */
export type Declared = (name: string) => Json | undefined;

/** What the steps before one did. */
interface Before {
	readonly changed: readonly ChangedKey[];
	/** The keys written to the rows of a repository, which a later find reads. */
	readonly written: readonly WrittenKey[];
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

/** A name as a spec gives it: `""` for anything that is not a text. */
const nameOf = (value: unknown): string =>
	typeof value === "string" ? value : "";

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
	if (first === undefined || first === SOMEWHERE) return true;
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
function innerOf(place: readonly string[], at: readonly string[]) {
	const told = at.indexOf(SOMEWHERE);
	const start = told < 0 ? place.length : Math.min(told, place.length);
	if (at.length <= start) return undefined;
	if (place.slice(0, start).some((key, index) => key !== at[index])) {
		return undefined;
	}
	// The key may be right there.
	return at.slice(told === start ? start + 1 : start);
}

const union = <Item>(...lists: (readonly Item[])[]): Item[] => [
	...new Set(lists.flat()),
];

/** What the steps before `step` set. */
export interface ChangedBefore {
	/** The keys `reference` reads; for a name alone, all those of its value. */
	(step: Json, reference: string): readonly ChangedKey[];
	/** The keys among `keys` written to the rows of the repository `dependency`, which a condition on them picks. */
	picked(
		step: Json,
		dependency: string,
		keys: readonly string[],
	): readonly ChangedKey[];
	/** Every key written to a row. */
	written(step: Json): readonly WrittenKey[];
	/** The entity of a repository, by the name of the dependency. */
	entityOf(dependency: string): string;
}

/** What a use case did once it ran, for the one that calls it. */
interface Ran {
	readonly written: readonly WrittenKey[];
	/** The keys it set on a value it was given: `["input", "post", "ownerId"]`. */
	readonly given: readonly ChangedKey[];
	/** The entities it finds or writes, which it may answer. */
	readonly entities: ReadonlySet<string>;
}

const NOTHING_RAN: Ran = { written: [], given: [], entities: new Set() };

/** The kinds of step that reach the rows of a repository. */
const REACHING = [
	"find",
	"update",
	"patch",
	"increment",
	...MANY_KINDS,
] as const;

/** The values told of one key, and the places told with their whole path, before they are told as one. A key is always told. */
const MAX_VALUES = 8;
const MAX_PLACES = 64;
const SEVERAL = "several values";

/** The items of `keys` with one per `idOf`, with no condition they ran under. */
const oneOf = <Key extends ChangedKey>(
	keys: readonly Key[],
	idOf: (key: Key) => unknown,
): Key[] => [
	...new Map(
		keys.map((held) => [JSON.stringify(idOf(held)), { ...held, under: [] }]),
	).values(),
];

/** One of each of `keys`, and one alone for a place, by `placeOfKey`, set to many values. */
function withFewValues<Key extends ChangedKey>(
	keys: readonly Key[],
	placeOfKey: (key: Key) => readonly unknown[],
): Key[] {
	const single = oneOf(keys, (held) => [...placeOfKey(held), held.value]);
	const values = Map.groupBy(single, (held) =>
		JSON.stringify(placeOfKey(held)),
	);
	return [...values.values()].flatMap((held) => {
		const [first] = held;
		return first === undefined || held.length <= MAX_VALUES
			? held
			: [{ ...first, value: SEVERAL }];
	});
}

/**
 * The keys written, one of each: what a use case writes twice says the same
 * to who calls it. A key written with many values is told once, so that calls
 * of calls do not multiply them.
 */
const distinctWrites = (keys: readonly WrittenKey[]): WrittenKey[] =>
	withFewValues(keys, ({ to, at, key }) => [to, at, key]);

/**
 * The same of the keys set on what a use case was given. With many places,
 * those deep in a key of the input are told as somewhere in it, by the last
 * key: calls of calls may give longer paths each time.
 */
function distinctGiven(keys: readonly ChangedKey[]): ChangedKey[] {
	const placeOfKey = ({ at }: ChangedKey) => at;
	const single = withFewValues(keys, placeOfKey);
	const places = new Set(single.map(({ at }) => JSON.stringify(at)));
	if (places.size <= MAX_PLACES) return single;
	const short = single.map((held) => {
		const [input = "", name = "", ...rest] = held.at;
		const key = rest.at(-1);
		return rest.length < 2 || key === undefined
			? held
			: { ...held, at: [input, name, SOMEWHERE, key] };
	});
	return withFewValues(short, placeOfKey);
}

/** What the use cases a spec declares did, read once each. */
const RAN = new WeakMap<Declared, Map<Json, Ran>>();

/** A value of a called use case, as the one that calls it with `input` gives it. */
function givenBy(value: unknown, input: unknown): unknown {
	if (!isReference(value)) return value;
	const [name, key, ...rest] = value.split(".");
	if (name !== "$input" || key === undefined) return value;
	const held = isReference(input)
		? `${input}.${key}`
		: isObject(input)
			? input[key]
			: undefined;
	if (rest.length === 0) return held ?? value;
	return isReference(held) ? [held, ...rest].join(".") : value;
}

/**
 * What the steps of `useCase` set before each of them, the use cases they
 * call included. A comparison of a key that an earlier step set says nothing
 * of the row as it was found: it compares what the use case has just put
 * there. `written` is what was written before the use case ran. The use
 * cases called are read once for each `declared`: give the same one for the
 * same spec.
 */
export function changedKeysOf(
	useCase: Json,
	declared: Declared,
	written: readonly WrittenKey[] = [],
): ChangedBefore {
	const ran = RAN.get(declared) ?? new Map<Json, Ran>();
	RAN.set(declared, ran);
	return changesOf(useCase, declared, written, ran).before;
}

/** `changedKeysOf`, with what `useCase` did in the end; `ran` has the use cases already read. */
function changesOf(
	useCase: Json,
	declared: Declared,
	already: readonly WrittenKey[],
	ran: Map<Json, Ran>,
): { readonly before: ChangedBefore; readonly end: Ran } {
	const { implementation } = useCase;
	const dependencies = isObject(useCase.dependencies)
		? useCase.dependencies
		: {};
	const befores = new Map<Json, Before>();
	const entityNamed = (dependency: unknown): string => {
		const name = nameOf(dependency);
		const named = nameOf(dependencies[name]) || name;
		return nameOf(declared(named)?.entity) || named;
	};
	/** What the use case a step calls does. */
	const ranBy = (step: Json): Ran => {
		const called =
			typeof step.call === "string"
				? declared(nameOf(dependencies[step.call]))
				: undefined;
		if (called === undefined) return NOTHING_RAN;
		const known = ran.get(called);
		if (known !== undefined) return known;
		// One that calls itself, which no valid spec has, adds nothing.
		ran.set(called, NOTHING_RAN);
		const end =
			called.generic === undefined
				? changesOf(called, declared, [], ran).end
				: ranByGeneric(called, declared);
		ran.set(called, end);
		return end;
	};

	const steps = everyStepOf(implementation).map(({ step }) => step);
	/** The names that only a `find` gives, each with the entity of its rows. */
	const found = new Map<string, string | undefined>();
	for (const { as, item, find } of steps) {
		if (typeof item === "string") found.set(item, undefined);
		if (typeof as !== "string") continue;
		const entity =
			typeof find === "string" ? entityNamed(find.split(".")[0]) : undefined;
		found.set(
			as,
			found.has(as) && found.get(as) !== entity ? undefined : entity,
		);
	}
	/** The value whose `id` a `build` takes, and the entity of its rows when it was found. */
	const rowOf = ({ values }: Json) => {
		const id = isObject(values) ? values.id : undefined;
		if (!isReference(id) || !id.endsWith(".id")) return undefined;
		const row = id.slice(0, -".id".length);
		return { row, entity: found.get(row.slice(1).split(".")[0] ?? "") };
	};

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
			for (const { built: _, kept, ...change } of changed) {
				const at = innerOf(place, change.at);
				// The id says which row it is, and what was read from storage is written already.
				if (at === undefined || kept || at[0] === "id" || at[0] === DEEP) {
					continue;
				}
				written.push({ ...change, at, to: entityNamed(step.update) });
			}
		}
		const patched =
			typeof step.patch === "string" ? step.patch : manyOf(step)?.repository;
		if (patched !== undefined && isObject(step.set)) {
			for (const [key, value] of Object.entries(step.set)) {
				written.push({
					at: [key],
					key: `${patched}.${key}`,
					value,
					under,
					to: entityNamed(patched),
				});
			}
		}
		const called = ranBy(step);
		for (const change of called.written) {
			// A standard update writes the keys its input gives.
			if (change.at.length === 0) {
				const input = isObject(step.input) ? step.input : {};
				for (const [key, value] of Object.entries(input)) {
					if (key === "id") continue;
					written.push({
						...change,
						at: [key],
						key: `${change.to}.${key}`,
						value,
						under,
					});
				}
				continue;
			}
			written.push({
				...change,
				value: givenBy(change.value, step.input),
				under,
			});
		}
		for (const change of called.given) {
			const [, key = "", ...rest] = change.at;
			const held = givenBy(`$input.${key}`, step.input);
			if (!isReference(held)) continue;
			changed.push({
				...change,
				at: [...placeOf(held, same), ...rest],
				key: [held, ...rest.filter((name) => name !== SOMEWHERE)].join("."),
				value: givenBy(change.value, step.input),
				under,
			});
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
		const answers =
			typeof step.find === "string"
				? new Set([entityNamed(step.find.split(".")[0])])
				: called.entities;
		if (answers.size > 0) {
			for (const { to, ...write } of written) {
				if (answers.has(to)) {
					others.push({ ...write, at: [as, DEEP, ...write.at] });
				}
			}
		}
		if (step.build !== undefined && isObject(step.values)) {
			const from = rowOf(step);
			for (const [key, value] of Object.entries(step.values)) {
				const read = isReference(value) ? reading(value, nested, false) : [];
				const same = from !== undefined && value === `${from.row}.${key}`;
				for (const { kept, ...change } of read) {
					others.push({
						...change,
						at: [as, key],
						// Still that row only when the `id` is of the same value.
						...(same && kept === step.build ? { kept } : {}),
					});
				}
				// What another built value was given is told already.
				if (read.some(({ built }) => built)) continue;
				others.push({
					at: [as, key],
					key: `${nameOf(step.build)}.${key}`,
					value,
					under,
					built: true,
					...(same && from.entity !== undefined && from.entity === step.build
						? { kept: from.entity }
						: {}),
				});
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

	const end = visit(
		isObject(implementation) && Array.isArray(implementation.steps)
			? implementation.steps
			: [],
		{ changed: [], written: already, same: new Map() },
		[],
		0,
	);
	const writtenBefore = (step: Json) => befores.get(step)?.written ?? [];
	const read = (step: Json, reference: string) => {
		const before = befores.get(step);
		return before === undefined || !isReference(reference)
			? []
			: reading(reference, before, true);
	};
	return {
		before: Object.assign(read, {
			picked: (step: Json, dependency: string, keys: readonly string[]) => {
				const entity = entityNamed(dependency);
				return writtenBefore(step).filter(({ to, at }) => {
					const key = at.find((name) => name !== ITEM && name !== DEEP);
					return to === entity && key !== undefined && keys.includes(key);
				});
			},
			written: writtenBefore,
			entityOf: entityNamed,
		}),
		end: {
			written: distinctWrites(end.written),
			given: distinctGiven(
				end.changed.filter(({ at }) => at[0] === "input" && at.length > 1),
			),
			entities: new Set(
				steps.flatMap((step) => [
					...REACHING.flatMap((kind) =>
						typeof step[kind] === "string"
							? [entityNamed(step[kind].split(".")[0])]
							: [],
					),
					...ranBy(step).entities,
				]),
			),
		},
	};
}

/** What a standard use case did: `update` writes what its input gives, told by a key with no place. */
function ranByGeneric({ generic, repository }: Json, declared: Declared): Ran {
	const entity = declared(nameOf(repository))?.entity;
	if (typeof entity !== "string") return NOTHING_RAN;
	return {
		written:
			generic === "update"
				? [{ at: [], key: entity, value: undefined, under: [], to: entity }]
				: [],
		given: [],
		entities: new Set([entity]),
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
