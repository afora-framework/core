import { recordFieldOf } from "../blueprint/record-field";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { InvalidEncryptedKey } from "../encryption/exceptions";
import { derivedKeysOf } from "../record/derived-keys";
import { EntitySettings, EntityUniqueKeys } from "./abstract-entity";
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
	if (keys.size === 0) return undefined;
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
	for (const { key, path } of derivedKeysOf(Entity)?.steps ?? []) {
		const from = path?.[0];
		if (from !== undefined && keys.has(from) && !keys.has(key)) {
			invalid(
				source,
				`"${key}" is derived from "${from}", and would hold it in clear: list "${key}" in encrypted too.`,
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
