/**
 * The keys an entity stores encrypted: `"encrypted": ["document"]`, and
 * `"acceptPlain"`, those that may still be stored in clear while a table is
 * moved. An encrypted key is masked as a `sensitive` one is, and the store
 * cannot read it.
 */
import { identityKeysOf } from "./catalog";
import { fieldsOfDecl, typesIn } from "./graph";
import type { Field } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { sequenceKeysOf } from "./sequence";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { uniqueKeysOf } from "./unique-keys";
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

/** The standard use cases that match the owner in the store; the others compare the entity they loaded. */
const MATCHES_OWNER = [
	"list",
	"export",
	"restore",
	"sessionList",
	"sessionRevoke",
	"sessionRevokeAll",
];

/**
 * Tells `fail` of each encrypted key of `entity` that the options of the
 * standard use case `generic` match or order by in the store.
 */
export function checkEncryptedOptions(
	generic: string | undefined,
	entity: Decl | undefined,
	options: Json | undefined,
	fail: (option: string, message: string) => void,
): void {
	const keys = encryptedKeysOf(entity?.spec ?? {});
	if (keys.length === 0 || options === undefined) return;
	const refuse = (option: string, key: unknown): void => {
		if (typeof key !== "string" || !keys.includes(key)) return;
		fail(
			option,
			`"${key}" is encrypted in "${entity?.name}", and the store cannot read it, which "${option}" of "${generic}" needs.`,
		);
	};
	const { owner, orderBy } = options;
	if (isObject(owner) && MATCHES_OWNER.includes(String(generic))) {
		refuse("owner", owner.key ?? "ownerId");
	}
	if (
		["list", "export", "exportRun"].includes(String(generic)) &&
		Array.isArray(orderBy)
	) {
		for (const order of orderBy)
			if (isObject(order)) refuse("orderBy", order.key);
	}
}
