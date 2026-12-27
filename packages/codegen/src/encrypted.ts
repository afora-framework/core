/**
 * The keys an entity stores encrypted: `"encrypted": ["document"]`, and
 * `"acceptPlain"`, those that may still be stored in clear while a table is
 * moved. An encrypted key is masked as a `sensitive` one is, and the store
 * cannot read it.
 */
import type { UseCaseKeyRead, UseCaseStoredKeys } from "@afora/core";
import { identityKeysOf, pluginCopyOf, storedKeysOf } from "./catalog";
import { fieldsOfDecl, typesIn } from "./graph";
import type { Field } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { sequenceKeysOf } from "./sequence";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { entityOf } from "./team";
import { uniqueKeysOf } from "./unique-keys";
import { holdsSensitive } from "./views";
import { conditionsIn } from "./where-operators";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

/** The variable the default cipher reads its keys from. */
export const ENCRYPTION_KEYS = "AFORA_ENCRYPTION_KEYS";

const stringsIn = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** The keys the declaration `spec` lists in `encrypted`. */
export const encryptedKeysOf = (spec: Json): string[] =>
	stringsIn(spec.encrypted);

/** The keys the declaration `spec` lists as masked: its `sensitive`, and its `encrypted`. */
export const maskedKeysOf = (spec: Json): string[] => [
	...new Set([...stringsIn(spec.sensitive), ...encryptedKeysOf(spec)]),
];

/** Checks the `encrypted` and `acceptPlain` of an entity, as `entityOf` does; `known` are its keys. */
export function checkEncrypted(
	decl: Decl,
	known: ReadonlySet<string>,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { encrypted, acceptPlain, expires } = decl.spec;
	const listed = (option: string, value: unknown): string[] => {
		if (value === undefined) return [];
		if (
			!Array.isArray(value) ||
			value.some((key) => typeof key !== "string") ||
			new Set(value).size !== value.length
		) {
			issues.push(
				issue(
					[...path, option],
					"invalid_option",
					`"${option}" is a list of keys of the entity, each once.`,
				),
			);
			return [];
		}
		return value;
	};
	const keys = listed("encrypted", encrypted);
	const unique = uniqueKeysOf(decl, scope);
	const assigned = [...identityKeysOf(decl.spec), ...sequenceKeysOf(decl)];
	const fields: Readonly<Record<string, Field>> = fieldsOfDecl(decl) ?? {};
	/** Why the store has to read `key`, if it has to. */
	const refusal = (key: string): string | undefined => {
		const field = fields[key];
		const copy = stringsIn(decl.spec.plugins)
			.map((plugin) => pluginCopyOf(plugin, key))
			.find((found) => found !== undefined);
		if (copy !== undefined)
			return `"${copy}" holds a copy of "${key}", in clear and unique, for the store to find the row by: it cannot be encrypted.`;
		if (assigned.includes(key))
			return `"${key}" is assigned by afora, which reads it stored: it cannot be encrypted.`;
		if (unique.has(key))
			return `"${key}" is unique, and two encryptions of one value are never equal: it cannot be encrypted. Keep a digest of it in a key of its own, unique and sensitive.`;
		if (isObject(expires) && expires.at === key)
			return `"${key}" says when "${decl.name}" expires, which the store reads: it cannot be encrypted.`;
		if (
			field?.kind === "type" &&
			scope.decls.get(field.type)?.kind === "entity"
		)
			return `"${key}" holds an entity, which is stored by its id: encrypt the keys of "${field.type}".`;
		return undefined;
	};
	for (const [index, key] of keys.entries()) {
		const at = [...path, "encrypted", index];
		const refused = refusal(key);
		if (refused !== undefined) {
			issues.push(issue(at, "invalid_encrypted", refused));
		} else if (!known.has(key)) {
			issues.push(
				issue(
					at,
					"unknown_field",
					`"${key}" in encrypted is not a field of "${decl.name}". Fields: ${[...known].join(", ") || "(none)"}.`,
					{ name: key, among: known },
				),
			);
		}
	}
	for (const [index, key] of listed("acceptPlain", acceptPlain).entries()) {
		if (keys.includes(key)) continue;
		issues.push(
			issue(
				[...path, "acceptPlain", index],
				"invalid_encrypted",
				`"${key}" in acceptPlain is not in encrypted.`,
			),
		);
	}
	const heirs = new Map<string, string>();
	for (const [key, field] of Object.entries(fields)) {
		const { renamedFrom } = field as { readonly renamedFrom?: string };
		if (renamedFrom === undefined) continue;
		const other = heirs.get(renamedFrom);
		if (other !== undefined && (keys.includes(key) || keys.includes(other))) {
			issues.push(
				issue(
					[...path, "fields", key, "renamedFrom"],
					"invalid_encrypted",
					`"${other}" and "${key}" both have "renamedFrom": "${renamedFrom}", and one of them is encrypted: only one key can take its value.`,
				),
			);
		}
		if (other === undefined || keys.includes(key)) heirs.set(renamedFrom, key);
	}
	for (const { key, copy, from } of copiesIn(decl, fields, keys, scope)) {
		issues.push(
			issue(
				copy === key ? [...path, "derive", key] : [...path, "fields", key],
				"invalid_encrypted",
				`"${copy}" is derived from "${from}", which is encrypted, and would hold it in clear: list "${key}" in "encrypted" too.`,
			),
		);
	}
}

type Fields = Readonly<Record<string, Field>>;

/** A key that would hold in clear what another stores encrypted, and the path it is derived from. */
interface Copy {
	readonly key: string;
	/** The derived key: `key`, or one of the records it holds. */
	readonly copy: string;
	readonly from: string;
}

/** Whether `path`, from `fields` of `decl`, goes through an encrypted key: one of `keys`, or one of an entity held. */
function readsEncrypted(
	path: readonly string[],
	fields: Fields,
	keys: readonly string[],
	scope: Scope,
): boolean {
	let held: Fields | undefined = fields;
	let encrypted = keys;
	for (const segment of path) {
		if (encrypted.includes(segment)) return true;
		const field: Field | undefined = held?.[segment];
		const decl: Decl | undefined =
			field?.kind === "type" ? scope.decls.get(field.type) : undefined;
		encrypted = decl?.kind === "entity" ? encryptedKeysOf(decl.spec) : [];
		held = field?.kind === "inline" ? field.fields : decl && fieldsOfDecl(decl);
	}
	return false;
}

/** The keys of the entity `decl`, out of `keys`, that hold a copy of an encrypted key, in the records it holds too. */
function copiesIn(
	decl: Decl,
	fields: Fields,
	keys: readonly string[],
	scope: Scope,
): Copy[] {
	const derivedIn = (
		{ spec }: Decl,
		own: Fields,
		sealed: readonly string[],
	): (readonly [string, string])[] =>
		Object.entries(isObject(spec.derive) ? spec.derive : {}).flatMap(
			([key, source]) =>
				typeof source === "string" &&
				!sealed.includes(key) &&
				readsEncrypted(
					Object.hasOwn(own, source) ? [source] : source.split("."),
					own,
					sealed,
					scope,
				)
					? [[key, source] as const]
					: [],
		);
	const found: Copy[] = derivedIn(decl, fields, keys).map(([key, from]) => ({
		key,
		copy: key,
		from,
	}));
	for (const [key, field] of Object.entries(fields)) {
		if (keys.includes(key)) continue;
		const seen = new Set<string>();
		const pending = typesIn({ [key]: field });
		for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
			const held = scope.decls.get(name);
			const inner = held && fieldsOfDecl(held);
			// An entity is stored by its id.
			if (inner === undefined || held?.kind === "entity" || seen.has(name))
				continue;
			seen.add(name);
			pending.push(...typesIn(inner));
			for (const [copy, from] of derivedIn(held as Decl, inner, [])) {
				found.push({ key, copy: `${key}.${copy}`, from });
			}
		}
	}
	return found;
}

/** Checks that a repository names no encrypted key of `entity` where its store has to read it. */
export function checkEncryptedRepository(
	{ spec }: Decl,
	entity: Decl | undefined,
	path: Path,
	issues: SpecIssue[],
): void {
	const keys = encryptedKeysOf(entity?.spec ?? {});
	if (keys.length === 0) return;
	const refuse = (key: unknown, at: Path) => {
		if (typeof key !== "string" || !keys.includes(key)) return;
		issues.push(
			issue(
				[...path, ...at],
				"invalid_encrypted",
				`"${key}" is encrypted in "${entity?.name}", and the store cannot read it.`,
			),
		);
	};
	for (const [name, index] of Object.entries(
		isObject(spec.indexes) ? spec.indexes : {},
	)) {
		if (!isObject(index)) continue;
		for (const [at, key] of stringsIn(index.where).entries()) {
			refuse(key, ["indexes", name, "where", at]);
		}
	}
	if (isObject(spec.scope)) refuse(spec.scope.key, ["scope", "key"]);
	for (const key of Object.keys(isObject(spec.parents) ? spec.parents : {})) {
		refuse(key, ["parents", key]);
	}
	for (const [index, action] of stringsIn(spec.actions).entries()) {
		const key = keys.find(
			(name) =>
				action === `findManyBy${name.charAt(0).toUpperCase()}${name.slice(1)}`,
		);
		refuse(key, ["actions", index]);
	}
}

/** Tells `fail` of each encrypted key of `entity` that a `where` of a step matches. */
export function checkEncryptedWhere(
	where: Json,
	entity: Decl,
	at: Path,
	fail: (code: string, message: string, at: Path) => void,
): void {
	const keys = encryptedKeysOf(entity.spec);
	if (keys.length === 0) return;
	for (const { conditions, path } of conditionsIn(where, [])) {
		for (const key of Object.keys(conditions)) {
			if (!keys.includes(key)) continue;
			fail(
				"invalid_encrypted",
				`"${key}" is encrypted in "${entity.name}", and the store cannot match it.`,
				[...at, ...path, key],
			);
		}
	}
}

/** Tells `fail` of each encrypted key of `entity` that an `orderBy` of a step names. */
export function checkEncryptedOrder(
	orderBy: unknown,
	entity: Decl,
	at: Path,
	fail: (code: string, message: string, at: Path) => void,
): void {
	const keys = encryptedKeysOf(entity.spec);
	if (keys.length === 0 || !Array.isArray(orderBy)) return;
	for (const [index, order] of orderBy.entries()) {
		if (!isObject(order) || !keys.includes(String(order.key))) continue;
		fail(
			"invalid_encrypted",
			`"${order.key}" is encrypted in "${entity.name}", and the store cannot order by it.`,
			[...at, index, "key"],
		);
	}
}

/** The encryption options of an entity in canonical form. */
export function canonicalEncrypted(spec: Json): {
	encrypted?: string[];
	acceptPlain?: string[];
} {
	const encrypted = [...new Set(encryptedKeysOf(spec))].sort();
	const acceptPlain = [...new Set(stringsIn(spec.acceptPlain))].sort();
	return {
		...(encrypted.length > 0 ? { encrypted } : {}),
		...(acceptPlain.length > 0 ? { acceptPlain } : {}),
	};
}

/** `sensitive`, `encrypted` and `acceptPlain` as a spec has them, of a declaration as `describe()` gives it. */
export function describedEncryption({
	options,
	encrypted = [],
	acceptPlain = [],
}: {
	readonly options: { readonly sensitive: readonly string[] };
	readonly encrypted?: readonly string[];
	readonly acceptPlain?: readonly string[];
}): { sensitive?: string[]; encrypted?: string[]; acceptPlain?: string[] } {
	// `describe()` tells every key it masks.
	const sensitive = options.sensitive.filter((key) => !encrypted.includes(key));
	return {
		...(sensitive.length > 0 ? { sensitive } : {}),
		...(encrypted.length > 0 ? { encrypted: [...encrypted] } : {}),
		...(acceptPlain.length > 0 ? { acceptPlain: [...acceptPlain] } : {}),
	};
}

/** The entity `key` of `entity` holds, alone or in a list. */
function heldBy(entity: Decl, key: string, scope: Scope): Decl | undefined {
	const field = fieldsOfDecl(entity)?.[key];
	if (field === undefined) return undefined;
	const [name, ...others] = typesIn({ [key]: field });
	const held =
		name === undefined || others.length > 0 ? undefined : scope.decls.get(name);
	return held?.kind === "entity" ? held : undefined;
}

/** The keys `read` names, with the option that does, if one does. */
function namedBy(
	read: UseCaseKeyRead,
	options: Json,
): { readonly key: string; readonly option?: string }[] {
	if (typeof read === "string") return [{ key: read }];
	const path = read.option.split(".");
	const last = path.pop() as string;
	let holders: unknown[] = [options];
	for (const segment of path) {
		holders = holders.flatMap((held) => (isObject(held) ? held[segment] : []));
	}
	return holders.flatMap((held) => {
		const key = isObject(held) ? (held[last] ?? read.or) : undefined;
		return typeof key === "string"
			? [{ key, option: read.option.split(".")[0] as string }]
			: [];
	});
}

/**
 * Reports each key that the standard use case `generic`, or that of a formula
 * of a package, has the store read and is encrypted, and each it would copy
 * in clear and is masked, or has something masked in it, as the core refuses them (`requires.reads` and
 * `requires.copies` of its plugin).
 */
export function checkStoredKeys(
	generic: string | undefined,
	entity: Decl | undefined,
	options: unknown,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (generic === undefined || entity?.kind !== "entity") return;
	const given = isObject(options) ? options : {};
	const { reads = {}, copies = {} } = storedKeysOf(generic);
	const each = (
		stored: UseCaseStoredKeys,
		why: (key: string, entity: Decl) => string | undefined,
	): void => {
		for (const [at, keys] of Object.entries(stored)) {
			const [first = "", ...through] = at.split(".");
			let held =
				first === "repository" ? entity : entityOf(given[first], scope);
			for (const key of through) held = held && heldBy(held, key, scope);
			if (held === undefined) continue;
			for (const { key, option } of keys.flatMap((read) =>
				namedBy(read, given),
			)) {
				const reason = why(key, held);
				if (reason === undefined) continue;
				const from = option ?? (first === "repository" ? undefined : first);
				issues.push(
					issue(
						from === undefined
							? [...path, "repository"]
							: [...path, "options", from],
						"invalid_generic_option",
						reason,
					),
				);
			}
		}
	};
	each(reads, (key, { name, spec }) =>
		encryptedKeysOf(spec).includes(key)
			? `"${key}" is encrypted in "${name}", and the store cannot read it, which "${generic}" needs.`
			: undefined,
	);
	each(copies, (key, held) => {
		const field = fieldsOfDecl(held)?.[key];
		const how = encryptedKeysOf(held.spec).includes(key)
			? "is encrypted"
			: maskedKeysOf(held.spec).includes(key)
				? "is sensitive"
				: field !== undefined && holdsSensitive(field, scope)
					? "has something sensitive in it"
					: undefined;
		return how === undefined
			? undefined
			: `"${key}" ${how} in "${held.name}", and what "${generic}" gives or stores would hold a copy in clear.`;
	});
}
