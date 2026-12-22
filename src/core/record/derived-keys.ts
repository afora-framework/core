import { isBlueprint } from "../blueprint/is-blueprint";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import type { DerivePlan, DeriveStep } from "../parse/parse";
import {
	InvalidRecordDeclaration,
	UndeclaredRecordProperty,
} from "./exceptions";
import { isMarked } from "./marks";
import { sensitiveKeysOf } from "./mask";
import { sensitivePathOf } from "./sensitive";

/**
 * Under this key, a record class declared with `derive` (or with a plugin
 * that has one) holds its derived keys. @internal
 */
export const DerivedKeys = Symbol("derivedKeys");

/** What fills a derived key: the path of another key, or a function of the record's value. */
export type DerivedSource = string | ((value: never) => unknown);

/** The derived keys of a record class, checked and in the order they run. */
export interface DeclaredDerivedKeys extends DerivePlan {
	/** What fills each key, those of the plugins included. */
	readonly sources: ReadonlyMap<string, DerivedSource>;
	/** Those the `derive` option of the record itself gives. */
	readonly own: ReadonlyMap<string, DerivedSource>;
}

const NO_SOURCES: ReadonlyMap<string, DerivedSource> = new Map();

/** The derived keys of a record or an entity class; `undefined` when it has none. */
export function derivedKeysOf(Class: unknown): DeclaredDerivedKeys | undefined {
	return typeof Class === "function"
		? (Class as { readonly [DerivedKeys]?: DeclaredDerivedKeys })[DerivedKeys]
		: undefined;
}

/** What fills each derived key of `Class`, none for a class without any. */
export function derivedSourcesOf(
	Class: unknown,
): ReadonlyMap<string, DerivedSource> {
	return derivedKeysOf(Class)?.sources ?? NO_SOURCES;
}

let readingStored = false;

/**
 * Runs `read`, which builds records from what a store holds: no key of
 * theirs, at any depth, is derived, so a row without one fails as it would
 * without `derive`. Synchronous.
 */
export function withoutDeriving<Result>(read: () => Result): Result {
	const outer = readingStored;
	readingStored = true;
	try {
		return read();
	} finally {
		readingStored = outer;
	}
}

/** Whether the record being built comes from a store (see `withoutDeriving`). */
export function isReadingStored(): boolean {
	return readingStored;
}

const NO_KEYS: readonly string[] = [];
let withheld = NO_KEYS;

/**
 * Runs `build`, which makes one record: those of `keys` it is given no value
 * for stay absent instead of being derived. Synchronous.
 */
export function withholding<Result>(
	keys: readonly string[],
	build: () => Result,
): Result {
	const outer = withheld;
	withheld = keys;
	try {
		return build();
	} finally {
		withheld = outer;
	}
}

/** The keys the record being built does not derive (see `withholding`), for it alone and none inside it. */
export function takeWithheld(): readonly string[] {
	const keys = withheld;
	withheld = NO_KEYS;
	return keys;
}

/**
 * The keys `Class` derives, through any chain, from a key of `given`. A
 * function is not followed: it reads the whole value, so it counts as
 * reading what is given. Those of `fixed` are never derived.
 */
export function derivedFrom(
	Class: unknown,
	given: readonly string[],
	fixed: readonly string[],
): string[] {
	const reached = new Set(given);
	const derived: string[] = [];
	// In the order they run, a key comes after the one it is copied from.
	for (const { key, path } of derivedKeysOf(Class)?.steps ?? []) {
		if (reached.has(key) || fixed.includes(key)) continue;
		if (
			path === undefined ? given.length > 0 : reached.has(path[0] as string)
		) {
			reached.add(key);
			derived.push(key);
		}
	}
	return derived;
}

/** What `derivedKeysFrom` needs of the record being declared. */
interface Declaration {
	readonly name: string;
	readonly properties: IBlueprintCollection;
	/** Its sensitive keys, those of its properties and plugins included. */
	readonly sensitive: readonly string[];
	/** The keys an entity or its repository makes: neither read nor filled. */
	readonly assigned: readonly string[];
	/** The keys its plugins add, which only they derive or read. */
	readonly added: readonly string[];
	/** What the plugins of the record derive. */
	readonly plugins: ReadonlyMap<string, DerivedSource>;
}

/**
 * The derived keys of a record from its `derive` option and its plugins,
 * `undefined` without any. Throws `UndeclaredRecordProperty` for a key the
 * record does not have, and `InvalidRecordDeclaration` for what cannot be
 * derived: a key from itself or through a cycle, a key the entity makes or a
 * plugin adds, a
 * path through a list or a variant, or a sensitive value into a key that is
 * not sensitive, where it would no longer be masked.
 */
export function derivedKeysFrom(
	derive: unknown,
	declaration: Declaration,
): DeclaredDerivedKeys | undefined {
	const { name, properties, assigned, added, plugins } = declaration;
	if (derive === undefined && plugins.size === 0) return undefined;
	const invalid = (details: string): never => {
		throw new InvalidRecordDeclaration({ source: name, details });
	};
	if (
		derive !== undefined &&
		(typeof derive !== "object" || derive === null || Array.isArray(derive))
	) {
		invalid('"derive" must be an object of sources by key.');
	}
	const own = new Map(
		Object.entries((derive ?? {}) as Record<string, DerivedSource>),
	);
	const sources = new Map([...plugins, ...own]);
	if (sources.size === 0) return undefined;

	const paths = new Map<string, readonly string[]>();
	for (const [key, source] of sources) {
		const unknown = (path: string): never => {
			throw new UndeclaredRecordProperty({
				source: name,
				details: { key: path },
			});
		};
		const made = (path: string) =>
			invalid(
				`"${path}" is made by the entity or its repository: "derive" neither fills it nor reads it.`,
			);
		const foreign = (path: string) =>
			invalid(
				`"${path}" is a key of a plugin: "derive" names the keys of the blueprint of "${name}", and a plugin derives its own.`,
			);
		if (assigned.includes(key)) made(key);
		if (own.has(key) && added.includes(key)) foreign(key);
		if (!Object.hasOwn(properties, key)) unknown(key);
		if (typeof source === "function") continue;
		if (typeof source !== "string") {
			invalid(
				`"derive.${key}" must be the key it is copied from, or a function.`,
			);
		}
		const path = Object.hasOwn(properties, source)
			? [source]
			: source.split(".");
		const [root] = path as [string];
		if (assigned.includes(root)) made(root);
		if (own.has(key) && added.includes(root)) foreign(root);
		if (root === key) invalid(`"${key}" is derived from itself.`);
		checkPath(key, source, path, declaration, unknown, invalid);
		paths.set(key, path);
	}

	return Object.freeze({
		sources,
		own,
		hidden: Object.freeze([...assigned]),
		steps: Object.freeze(stepsOf(sources, paths, properties, invalid)),
	});
}

/** Checks that `path`, the source of `key`, is one, and leaks nothing sensitive. */
function checkPath(
	key: string,
	source: string,
	path: readonly string[],
	{ properties, sensitive }: Declaration,
	unknown: (path: string) => never,
	invalid: (details: string) => never,
): void {
	let fields = properties;
	let masked = sensitive;
	let secret = false;
	let field: BlueprintField | undefined;
	for (const [index, segment] of path.entries()) {
		if (!Object.hasOwn(fields, segment)) unknown(source);
		field = fields[segment] as BlueprintField;
		secret ||=
			masked.includes(segment) || isMarked(field, "sensitive", { lists: true });
		if (index === path.length - 1) break;
		const record = recordFieldOf(field)?.record;
		const held: AnyBlueprint | undefined =
			record?.blueprint ?? (isBlueprint(field) ? field : undefined);
		if (held === undefined) {
			throw invalid(
				`"derive.${key}" reads "${source}", but "${path.slice(0, index + 1).join(".")}" is not an object of named keys.`,
			);
		}
		fields = held.properties;
		masked = [
			...((record as { readonly options?: { sensitive?: string[] } })?.options
				?.sensitive ?? []),
			...sensitiveKeysOf(held),
		];
	}
	if (sensitive.includes(key)) return;
	// The same record or blueprint in both keys masks its own values in both.
	const holdsSecret =
		field !== properties[key] &&
		sensitivePathOf(field as AnyBlueprint) !== undefined;
	if (secret || holdsSecret) {
		invalid(
			`"derive.${key}" copies "${source}", which is sensitive, into a key that is not: list "${key}" in "sensitive" too.`,
		);
	}
}

/**
 * The steps in the order they run: each copy after the one it reads, then
 * each function in the order of the blueprint, followed by the copies of
 * what it gives.
 */
function stepsOf(
	sources: ReadonlyMap<string, DerivedSource>,
	paths: ReadonlyMap<string, readonly string[]>,
	properties: IBlueprintCollection,
	invalid: (details: string) => never,
): DeriveStep[] {
	/** The copies by the function key their chain starts at, `undefined` for none, each with its place in the chain. */
	const copies = new Map<string | undefined, [number, DeriveStep][]>();
	for (const [key, path] of paths) {
		const chain = [key];
		let origin: string | undefined;
		for (let next = path[0] as string; ; ) {
			if (chain.includes(next)) {
				invalid(`"derive" has a cycle: ${[...chain, next].join(" from ")}.`);
			}
			const further = paths.get(next);
			if (further === undefined) {
				origin = sources.has(next) ? next : undefined;
				break;
			}
			chain.push(next);
			next = further[0] as string;
		}
		const list = copies.get(origin) ?? [];
		list.push([chain.length, { key, path, make: undefined }]);
		copies.set(origin, list);
	}
	const copiesFrom = (origin: string | undefined): DeriveStep[] =>
		(copies.get(origin) ?? [])
			.sort(([one], [other]) => one - other)
			.map(([, step]) => step);

	const steps = copiesFrom(undefined);
	for (const key of Object.keys(properties)) {
		const make = sources.get(key);
		if (typeof make !== "function") continue;
		steps.push(
			{ key, path: undefined, make: make as DeriveStep["make"] },
			...copiesFrom(key),
		);
	}
	return steps;
}
