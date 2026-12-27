import { isBlueprint } from "../core/blueprint/is-blueprint";
import { isBlueprintList } from "../core/blueprint/list";
import { invalidValueOf } from "../core/blueprint/parse";
import {
	isOptionalRecord,
	isRecordClass,
} from "../core/blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintInput,
	IBlueprint,
	IBlueprintCollection,
} from "../core/blueprint/types/blueprint.interface";
import {
	blueprintOfVariant,
	isBlueprintVariant,
} from "../core/blueprint/variant";
import { assignedKeysOf } from "../core/entity/abstract-entity";
import { isEntityClass } from "../core/entity/entity";
import { derivingParserOf } from "../core/parse/parse";
import { isProperty } from "../core/property/is-property";
import { derivedKeysOf, derivedSourcesOf } from "../core/record/derived-keys";
import { recordNameOf } from "../core/record/name";
import { Demo } from "../core/symbols/demo";
import { MissingSample } from "./exceptions";

type Path = readonly (string | number)[];

const missing = (path: Path, reason: string): never => {
	throw new MissingSample({
		source: "exampleOf",
		details: { key: path.join("."), reason },
	});
};

/** The sample of `field` at `path`, or `absent` for a field left out. */
function sampleOf(field: unknown, path: Path): unknown {
	if (isProperty(field)) {
		const sample = field.type[Demo];
		if (sample === undefined) {
			missing(path, "its property has no default; give it in the overrides.");
		}
		return sample;
	}
	if (isBlueprint(field)) return samplesOf(field, path, new Set());
	if (isRecordClass(field)) {
		// What the record derives is left to it, as for any input.
		return samplesOf(
			field.blueprint,
			path,
			new Set(derivedSourcesOf(field).keys()),
		);
	}
	if (isBlueprintList(field)) {
		const items: unknown[] = [];
		for (let index = 0; index < (field.minItems ?? 0); index++) {
			items.push(sampleOf(field.item, [...path, index]));
		}
		return items;
	}
	if (isBlueprintVariant(field)) {
		const [name, variant] = Object.entries(
			field.variants as Record<string, unknown>,
		)[0] as [string, never];
		return {
			[field.key]: name,
			...samplesOf(
				blueprintOfVariant(variant),
				path,
				new Set(derivedSourcesOf(variant).keys()),
			),
		};
	}
	return missing(path, "the field is of a kind exampleOf does not know.");
}

/** Whether `field`, as a key of a blueprint, accepts `undefined`. */
function isOptional(field: unknown): boolean {
	if (isProperty(field)) return field.type.optional === true;
	if (isOptionalRecord(field)) return true;
	return (field as { readonly optional?: unknown }).optional === true;
}

/** A sample of every required key of `blueprint`, but those of `skip`. */
function samplesOf(
	blueprint: AnyBlueprint,
	path: Path,
	skip: ReadonlySet<string>,
): Record<string, unknown> {
	const value: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(blueprint.properties)) {
		if (skip.has(key) || isOptional(field)) continue;
		value[key] = sampleOf(field, [...path, key]);
	}
	return value;
}

/** `samples` with `overrides` over them; a key overridden with `undefined` is left out. */
function withOverrides(
	samples: Record<string, unknown>,
	overrides: object,
): Record<string, unknown> {
	const value = { ...samples };
	for (const [key, given] of Object.entries(overrides)) {
		if (given === undefined) delete value[key];
		else put(value, key, given);
	}
	return value;
}

/**
 * Sets `key` of `target` as an own property: a `__proto__` key given in
 * overrides (from `JSON.parse`) stays a key, which the blueprint rejects,
 * instead of setting the prototype.
 */
function put(target: Record<string, unknown>, key: string, value: unknown) {
	Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function checkBlueprint(blueprint: unknown, source: string): void {
	if (!isBlueprint(blueprint)) {
		throw new TypeError(`${source} expects a blueprint made by blueprintOf.`);
	}
}

/**
 * A valid input for `blueprint`: each required property from its sample
 * (the `default` its `demo()` uses), nested blueprints, records and the
 * first variant of a variant field included, a list with its `minItems`
 * items (none by default), and the optional keys left out. `overrides`
 * replace keys, an optional one included, and are checked with the rest: the
 * value is parsed by `blueprint` before it is returned.
 *
 * Which sample a property gives is not part of the contract (a property may
 * change its `default`); only that the example is valid for the blueprint.
 *
 * @throws {@link MissingSample} when a required property has no `default` and `overrides` do not give it; the message names the key.
 * @throws {@link InvalidBlueprintValue} when an override is not valid, or is not a key of the blueprint.
 *
 * @example
 * ```ts
 * import { blueprintOf } from "@afora/core";
 * import { exampleOf } from "@afora/core/testing";
 *
 * const Address = blueprintOf((ctx) => ({ street: ctx.string, zip: ctx.string }));
 *
 * exampleOf(Address); // { street: "demo", zip: "demo" }
 * exampleOf(Address, { zip: "01310-100" }); // { street: "demo", zip: "01310-100" }
 * ```
 */
export function exampleOf<Properties extends IBlueprintCollection>(
	blueprint: IBlueprint<Properties, boolean>,
	overrides: Partial<BlueprintInput<Properties>> = {},
): BlueprintInput<Properties> {
	checkBlueprint(blueprint, "exampleOf");
	const value = withOverrides(
		samplesOf(blueprint as AnyBlueprint, [], new Set(Object.keys(overrides))),
		overrides,
	);
	(blueprint as AnyBlueprint).parse(value);
	return value as BlueprintInput<Properties>;
}

const SequenceBrand = Symbol("afora.testing.sequence");

/** A value that differs on each build of a factory, made by {@link sequence}. */
export interface Sequence<Value> {
	readonly [SequenceBrand]: (n: number) => Value;
}

/**
 * A value for the defaults of {@link factoryOf} that differs on each build:
 * `fn` gets the number of the build, from 1.
 *
 * @example
 * ```ts
 * import { sequence } from "@afora/core/testing";
 *
 * const email = sequence((n) => `user${n}@example.com`);
 * ```
 */
export function sequence<Value>(fn: (n: number) => Value): Sequence<Value> {
	if (typeof fn !== "function") {
		throw new TypeError("sequence expects a function of the build number.");
	}
	return Object.freeze({ [SequenceBrand]: fn });
}

function isSequence(value: unknown): value is Sequence<unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as Partial<Sequence<unknown>>)[SequenceBrand] === "function"
	);
}

/** What the constructor of `Class` takes. */
export type FactoryInput<Class extends AnyRecordClass> =
	ConstructorParameters<Class>[0];

/** The defaults of {@link factoryOf}: values of the input, or a {@link Sequence} of one. */
export type FactoryDefaults<Class extends AnyRecordClass> = {
	readonly [Key in keyof FactoryInput<Class>]?:
		| FactoryInput<Class>[Key]
		| Sequence<FactoryInput<Class>[Key]>;
};

/** What {@link factoryOf} gives. */
export interface Factory<Class extends AnyRecordClass> {
	/** A new instance of the class, for the defaults and `overrides`. */
	build(overrides?: Partial<FactoryInput<Class>>): InstanceType<Class>;
	/** The plain input `build` would construct, checked by the blueprint. */
	input(overrides?: Partial<FactoryInput<Class>>): FactoryInput<Class>;
}

/** `sample` in the numbered form of build `n`, if one is valid for `property`. */
function numbered(
	property: { safeParse(value: unknown): { readonly issues?: unknown } },
	sample: unknown,
	n: number,
): unknown {
	const candidates: unknown[] = [];
	if (typeof sample === "number") candidates.push(sample + n);
	if (typeof sample === "bigint") candidates.push(sample + BigInt(n));
	if (typeof sample === "string") {
		const at = sample.lastIndexOf("@");
		if (at > 0) {
			candidates.push(`${sample.slice(0, at)}${n}${sample.slice(at)}`);
		}
		candidates.push(`${sample}-${n}`, `${sample}${n}`);
		// A UUID or another key of hex digits: its last twelve, numbered.
		if (/[0-9a-f]{12}$/i.test(sample)) {
			candidates.push(`${sample.slice(0, -12)}${String(n).padStart(12, "0")}`);
		}
	}
	return candidates.find((candidate) => !property.safeParse(candidate).issues);
}

/**
 * The key to number so that a derived `key` of `Class` differs on each
 * build: the one its value is copied from, through other derived keys, or
 * `key` itself when a function makes it or it is read from inside an object.
 */
function numberedKeyOf(Class: AnyRecordClass, key: string): string {
	const sources = derivedSourcesOf(Class);
	let origin = key;
	for (
		let source = sources.get(origin);
		source !== undefined;
		source = sources.get(origin)
	) {
		if (
			typeof source !== "string" ||
			!isProperty(Class.blueprint.properties[source])
		) {
			return key;
		}
		origin = source;
	}
	return origin;
}

/** Throws, as the `parse` of the blueprint of `Class`, for an input it rejects, once its derived keys are filled. */
function checkInput(
	Class: AnyRecordClass,
	value: Record<string, unknown>,
): void {
	const { blueprint } = Class;
	const derived = derivedKeysOf(Class);
	if (derived === undefined) {
		blueprint.parse(value);
		return;
	}
	const parse = derivingParserOf(
		blueprint.properties,
		recordNameOf(Class),
		derived,
		false,
		() => [],
	);
	const { issues } = parse(value);
	if (issues !== undefined) throw invalidValueOf(issues, "blueprint");
}

/** How many inputs the factories of each class have made, which numbers its unique keys. */
const uniqueCounts = new WeakMap<object, number>();

/**
 * A factory of instances of `Class` (a record or an entity class) for
 * tests: `build(overrides?)` gives a new instance, `input(overrides?)` the
 * plain input it is built from. Each starts from `exampleOf` of the
 * blueprint of the class, then `defaults`, then `overrides`; a default made
 * by `sequence(fn)` gives `fn(n)` on build `n`, from 1. The identity keys of
 * an entity are left out, so the entity makes them, and each unique key the
 * class declares gets a numbered sample on each build (`demo1@example.com`,
 * `demo-slug-2`), so that two builds do not collide. That number counts the
 * builds of every factory of the class, so two factories of it do not collide
 * either; a sequence counts the builds of its own factory. A key the class
 * derives (`options.derive`) is left out too, so the class fills it, and a
 * unique one gets its number from the key it is copied from.
 *
 * @throws {@link MissingSample} when a key has no sample, or a unique key has no valid numbered one: give it in `defaults`.
 * @throws {@link InvalidBlueprintValue} when a default or an override is not valid.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf } from "@afora/core";
 * import { factoryOf, sequence } from "@afora/core/testing";
 *
 * class User extends entityOf(
 * 	blueprintOf((ctx) => ({ name: ctx.text, email: ctx.email })),
 * 	{ unique: ["email"] },
 * ) {}
 *
 * const users = factoryOf(User, { email: sequence((n) => `user${n}@example.com`) });
 * const ana = users.build({ name: "Ana" }); // ana.email === "user1@example.com"
 * ```
 */
export function factoryOf<Class extends AnyRecordClass>(
	Class: Class,
	defaults: FactoryDefaults<Class> = {},
): Factory<Class> {
	if (!isRecordClass(Class)) {
		throw new TypeError("factoryOf expects a record or an entity class.");
	}
	if (typeof defaults !== "object" || defaults === null) {
		throw new TypeError("factoryOf expects its defaults to be an object.");
	}
	const blueprint = Class.blueprint;
	const identity = new Set(isEntityClass(Class) ? assignedKeysOf(Class) : []);
	const declared = (Class as { readonly options?: { unique?: unknown } })
		.options?.unique;
	const derived = derivedSourcesOf(Class);
	const unique = (Array.isArray(declared) ? (declared as string[]) : []).filter(
		(key) => !identity.has(key) && isProperty(blueprint.properties[key]),
	);
	let builds = 0;

	const input = (overrides: object = {}): FactoryInput<Class> => {
		builds += 1;
		const n = builds;
		// Unique keys are numbered per class, so two factories of it do not collide.
		const u = (uniqueCounts.get(Class) ?? 0) + 1;
		uniqueCounts.set(Class, u);
		const given: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(defaults)) {
			put(given, key, isSequence(value) ? value[SequenceBrand](n) : value);
		}
		for (const [key, value] of Object.entries(overrides))
			put(given, key, value);
		const skip = new Set([
			...identity,
			...derived.keys(),
			...Object.keys(given),
		]);
		const value = samplesOf(blueprint, [], skip);
		for (const name of unique) {
			if (Object.hasOwn(given, name)) continue;
			const key = numberedKeyOf(Class, name);
			// A derived key follows the source it was given.
			if (key !== name && Object.hasOwn(given, key)) continue;
			const property = blueprint.properties[key] as never as {
				readonly type: { readonly [Demo]: unknown };
				safeParse(value: unknown): { readonly issues?: unknown };
			};
			const varied = numbered(property, property.type[Demo], u);
			if (varied === undefined) {
				missing(
					[key],
					"it is a unique key whose sample has no valid numbered form; give a sequence in the defaults of factoryOf.",
				);
			}
			value[key] = varied;
		}
		const made = withOverrides(value, given);
		// Checked with the samples of the identity keys the entity makes, which
		// are not returned: no id is made, so a test's ids stay in order.
		const checked = {
			...samplesOf(
				blueprint,
				[],
				new Set([...derived.keys(), ...Object.keys(made)]),
			),
			...made,
		};
		checkInput(Class, checked);
		return made as FactoryInput<Class>;
	};

	return Object.freeze({
		input: (overrides?: object) => input(overrides),
		build: (overrides?: object) =>
			new Class(input(overrides)) as InstanceType<Class>,
	}) as Factory<Class>;
}
