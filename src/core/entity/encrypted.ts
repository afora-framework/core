import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { InvalidEncryptedKey } from "../encryption/exceptions";
import { isProperty } from "../property/is-property";
import { derivedKeysOf } from "../record/derived-keys";
import { EntitySettings, EntityUniqueKeys } from "./abstract-entity";
import { copiedBy } from "./derivation";
import { EntityClassBrand } from "./event";
import type { EntityStorageSettings } from "./types/entity.interface";

/** The encryption options of an entity, as `entityOf` was given them. */
interface EncryptionOptions {
	readonly name?: string;
	readonly encrypted?: readonly string[];
	readonly acceptPlain?: readonly string[];
	readonly sensitive?: readonly string[];
	readonly expires?: object;
}

/** The encrypted keys of an entity, and those that may still be stored in clear. */
export interface EntityEncryption {
	readonly keys: ReadonlySet<string>;
	readonly acceptPlain: ReadonlySet<string>;
}

/** A class with a blueprint. */
interface Holder {
	readonly blueprint: { readonly properties: IBlueprintCollection };
}

function invalid(source: string, reason: string): never {
	throw new InvalidEncryptedKey({ source, details: { reason } });
}

/** The keys `list`, the option `option` of the entity `source`, names, each once. */
function keysOf(
	source: string,
	option: string,
	list: unknown,
): readonly string[] {
	if (list === undefined) return [];
	if (!Array.isArray(list) || list.some((key) => typeof key !== "string")) {
		invalid(source, `expected ${option} to be a list of keys.`);
	}
	const twice = list.find((key, index) => list.indexOf(key) !== index);
	if (twice !== undefined) invalid(source, `${option} names "${twice}" twice.`);
	return list;
}

/** `options.sensitive` with the encrypted keys, which are masked everywhere too. */
export function sensitiveWithEncrypted(
	options: EncryptionOptions,
): readonly string[] {
	const { encrypted, sensitive = [] } = options;
	if (encrypted === undefined) return sensitive;
	const keys = keysOf(options.name ?? "entity", "encrypted", encrypted);
	return [...new Set([...sensitive, ...keys])];
}

/** The blueprint `field` holds, with the class of its record; `undefined` for a value, a list or a variant. */
function heldBy(field: BlueprintField | undefined): Holder | undefined {
	const record = recordFieldOf(field)?.record;
	if (record !== undefined) return record as unknown as Holder;
	return isBlueprint(field) ? { blueprint: field } : undefined;
}

/**
 * What `Class` derives, in a key out of `keys`, those it encrypts, from an
 * encrypted key: its own, or that of an entity it holds, at any depth.
 */
function copyOf(
	Class: Holder,
	keys: ReadonlySet<string>,
):
	| {
			readonly key: string;
			readonly from: string;
			/** The derived key is one of afora's own, unique. */
			readonly unique?: true;
	  }
	| undefined {
	const derived = derivedKeysOf(Class);
	for (const { key, path = [] } of derived?.steps ?? []) {
		if (keys.has(key)) continue;
		const from = copiedBy(derived?.sources.get(key)).find((read) =>
			keys.has(read),
		);
		if (from !== undefined) return { key, from, unique: true };
		let held: Holder | undefined = Class;
		let encrypted: ReadonlySet<string> | undefined = keys;
		for (const segment of path) {
			if (encrypted?.has(segment)) return { key, from: path.join(".") };
			held = heldBy(held?.blueprint.properties[segment]);
			encrypted = encryptionIn(held)?.keys;
		}
	}
	return undefined;
}

/** `copyOf` of the records `field` holds, stored with the entity, at any depth. */
function copyIn(
	field: BlueprintField,
	seen = new Set<object>(),
): ReturnType<typeof copyOf> {
	const within = (fields: readonly unknown[]) => {
		for (const inner of fields) {
			const found = copyIn(inner as BlueprintField, seen);
			if (found !== undefined) return found;
		}
		return undefined;
	};
	if (isBlueprintList(field)) return within([field.item]);
	if (isBlueprintVariant(field)) return within(Object.values(field.variants));
	const held = heldBy(field);
	// An entity is stored by its id.
	if (held === undefined || EntityClassBrand in held) return undefined;
	if (seen.has(held.blueprint)) return undefined;
	seen.add(held.blueprint);
	return (
		copyOf(held, new Set()) ?? within(Object.values(held.blueprint.properties))
	);
}

/** Throws `InvalidEncryptedKey` when `Entity`, which encrypts `keys`, derives one it does not from an encrypted key. */
function assertCopiesEncrypted(
	source: string,
	Entity: Holder,
	keys: ReadonlySet<string>,
): void {
	const refuse = (key: string, copy: string, from: string): never =>
		invalid(
			source,
			`"${copy}" is derived from "${from}", which is encrypted, and would hold it in clear: list "${key}" in encrypted too.`,
		);
	const own = copyOf(Entity, keys);
	if (own?.unique) {
		invalid(
			source,
			`"${own.key}" holds a copy of "${own.from}", in clear and unique, for the store to find the row by: take "${own.from}" out of encrypted.`,
		);
	}
	if (own !== undefined) refuse(own.key, own.key, own.from);
	for (const [key, field] of Object.entries(Entity.blueprint.properties)) {
		const copy = keys.has(key) ? undefined : copyIn(field as BlueprintField);
		if (copy !== undefined) refuse(key, `${key}.${copy.key}`, copy.from);
	}
}

/** The key `field` was stored under before (`renamedFrom`), if any. */
export function olderKeyOf(field: BlueprintField): string | undefined {
	const property = fieldOf(field);
	return isProperty(property) ? property.type.renamedFrom : undefined;
}

/** Throws `InvalidEncryptedKey` when a key of `keys` and another take the value of one previous key: it would be stored in clear, or lost. */
function assertOneHeir(
	source: string,
	properties: IBlueprintCollection,
	keys: ReadonlySet<string>,
): void {
	const heirs = new Map<string, string>();
	for (const [key, field] of Object.entries(properties)) {
		const older = olderKeyOf(field as BlueprintField);
		if (older === undefined) continue;
		const other = heirs.get(older);
		if (other !== undefined && (keys.has(key) || keys.has(other))) {
			invalid(
				source,
				`"${other}" and "${key}" both have renamedFrom "${older}", and one of them is encrypted: only one key can take its value.`,
			);
		}
		if (other === undefined || keys.has(key)) heirs.set(older, key);
	}
}

/**
 * What the entity `Entity`, declared with `options`, encrypts; `undefined`
 * when nothing. `assigned` are the keys afora gives values to, and stores in
 * clear. Throws `InvalidEncryptedKey` for a key a store has to read.
 */
export function encryptionOf(
	Entity: object,
	options: EncryptionOptions,
	assigned: readonly string[],
): EntityEncryption | undefined {
	const source = options.name ?? "entity";
	const keys = new Set(keysOf(source, "encrypted", options.encrypted));
	const acceptPlain = keysOf(source, "acceptPlain", options.acceptPlain);
	const other = acceptPlain.find((key) => !keys.has(key));
	if (other !== undefined) {
		invalid(source, `acceptPlain names "${other}", which is not in encrypted.`);
	}
	assertCopiesEncrypted(source, Entity as Holder, keys);
	if (keys.size === 0) return undefined;
	assertOneHeir(source, (Entity as Holder).blueprint.properties, keys);
	if (options.name === undefined) {
		invalid(
			source,
			"an entity with encrypted keys needs its option name: the values are bound to it, and a bundler may rename the class.",
		);
	}
	const { blueprint, [EntityUniqueKeys]: unique } = Entity as {
		readonly blueprint: { readonly properties: IBlueprintCollection };
		readonly [EntityUniqueKeys]: readonly string[];
	};
	const { expires } = options as { readonly expires?: { at?: unknown } };
	for (const key of keys) {
		if (!Object.hasOwn(blueprint.properties, key)) {
			invalid(source, `"${key}" is not one of its keys.`);
		}
		if (assigned.includes(key)) {
			invalid(source, `"${key}" is assigned by afora, which reads it stored.`);
		}
		if (unique.includes(key)) {
			invalid(
				source,
				`"${key}" is unique, and two encryptions of one value are never equal. Keep a digest of it in a key of its own, unique and sensitive.`,
			);
		}
		if (expires?.at === key) {
			invalid(source, `"${key}" says when it expires, which the store reads.`);
		}
		const held = recordFieldOf(blueprint.properties[key] as BlueprintField);
		if (held !== undefined && EntityClassBrand in held.record) {
			invalid(
				source,
				`"${key}" holds an entity, which is stored by its id: encrypt the keys of that entity.`,
			);
		}
	}
	return Object.freeze({ keys, acceptPlain: new Set(acceptPlain) });
}

/** What the entity class `Entity` encrypts; `undefined` for one that encrypts nothing. */
export const encryptionIn = (Entity: unknown): EntityEncryption | undefined =>
	(
		Entity as
			| { readonly [EntitySettings]?: EntityStorageSettings }
			| null
			| undefined
	)?.[EntitySettings]?.encryption;

/** Whether `key` of the entity class `Entity` is stored encrypted. */
export const isEncryptedKey = (Entity: unknown, key: string): boolean =>
	encryptionIn(Entity)?.keys.has(key) === true;
