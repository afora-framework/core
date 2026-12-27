/**
 * The keys of an entity whose value the caller of a standard `create`,
 * `register` or `teamCreate` chooses: those its input takes, and those the entity derives
 * from them. The rules are those the core holds at declaration.
 */

import { keysOfApiKey } from "./api-key";
import { identityKeysOf } from "./catalog";
import { fieldsOfDecl } from "./graph";
import { sensitivePathIn } from "./jobs";
import type { Field } from "./model";
import { deriveOf } from "./record-derive";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";
import { transfersSecret } from "./transfer";
import { changeKeysOf, sensitiveKeysOf } from "./use-case";

type Json = Record<string, unknown>;

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const optionsOf = ({ options }: Json): Json =>
	isObject(options) ? options : {};

/** Whether the standard use case makes an entity from its input. */
export const makesEntity = ({ generic }: Json): boolean =>
	[
		"create",
		"register",
		"apiKeyCreate",
		"teamCreate",
		"import",
		"importRun",
	].includes(String(generic));

/** The keys the options of a `create` or a `register` keep out of its input. */
export function keptOut(spec: Json): string[] {
	const { omit, computed, values } = optionsOf(spec);
	return [
		...stringsOf(omit),
		...stringsOf(computed),
		...(isObject(values) ? Object.keys(values) : []),
	];
}

/** The keys of `entity` that `spec`, which makes one, sets itself, and all those its input does not take. */
function notInInput(
	spec: Json,
	entity: Decl,
	scope: Scope,
): { readonly set: ReadonlySet<unknown>; readonly out: ReadonlySet<unknown> } {
	const { omit, computed, values, owner } = optionsOf(spec);
	const held = scope.decls.get(String(spec.repository))?.spec.scope;
	const set = new Set<unknown>([
		...keysOfApiKey(spec),
		...stringsOf(computed),
		...(isObject(values) ? Object.keys(values) : []),
		...(isObject(owner) ? [owner.key ?? "ownerId"] : []),
		...(isObject(held) ? [held.key] : []),
	]);
	return {
		set,
		out: new Set<unknown>([
			...set,
			...stringsOf(omit),
			...identityKeysOf(entity.spec),
		]),
	};
}

/** Whether `field` holds an entity, or a list of them. */
const holdsEntity = (field: Field, scope: Scope): boolean =>
	field.kind === "type" && scope.decls.get(field.type)?.kind === "entity";

/** Whether an input takes `field`: neither a list of entities nor one that may be absent is loaded. */
const isTaken = (field: Field, scope: Scope): boolean =>
	field.kind !== "sequence" &&
	!(
		holdsEntity(field, scope) &&
		(field.list !== undefined || field.optional === true)
	);

/**
 * Checks that `omit` of a use case that makes an entity leaves out no key the
 * entity needs and nothing else gives, which the core refuses as it is declared.
 */
export function checkOmitted(
	spec: Json,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string, message: string) => unknown,
): void {
	if (entity?.kind !== "entity" || !makesEntity(spec)) return;
	const { set } = notInInput(spec, entity, scope);
	const derived = deriveOf(entity.spec);
	const fields = fieldsOfDecl(entity) ?? {};
	for (const key of new Set(stringsOf(optionsOf(spec).omit))) {
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
		if (field === undefined || field.kind === "sequence") continue;
		if (field.optional === true || set.has(key)) continue;
		if (Object.hasOwn(derived, key) && !holdsEntity(field, scope)) continue;
		// A property of its own may be optional by itself.
		if (
			field.kind === "type" &&
			scope.decls.get(field.type)?.kind === "property"
		)
			continue;
		invalid(
			"omit",
			`"${key}" is required and cannot be omitted: nothing else gives it. Take it out of "omit", make it optional, or give it in "values".`,
		);
	}
}

/** The secrets the input of a standard use case takes besides keys of the entity. */
const OWN_SECRETS: Readonly<Record<string, readonly string[]>> = {
	login: ["password"],
	changePassword: ["currentPassword", "password"],
	refresh: ["refreshToken"],
	emailLinkFinish: ["token", "browser"],
	oauthCallback: ["code", "state", "flow"],
	oauthLink: ["code", "state", "flow"],
	passwordResetFinish: ["token", "password"],
	changeEmail: ["currentPassword"],
	loginVerify: ["challenge", "code"],
	totpStart: ["currentPassword", "code"],
	totpConfirm: ["code"],
	totpStop: ["currentPassword", "code"],
	totpRecovery: ["currentPassword", "code"],
	teamJoin: ["token"],
};

const VERSIONED = ["id", "version"];
/**
 * The keys of the entity that the input of a standard use case takes by name,
 * besides those of a `create` or the change keys of an `update`. The input of
 * one that is not here is its own, whatever the entity calls its keys.
 */
const ENTITY_KEYS: Readonly<Record<string, readonly string[]>> = {
	get: ["id"],
	update: VERSIONED,
	delete: VERSIONED,
	restore: VERSIONED,
	publish: ["id"],
	unpublish: ["id"],
	archive: ["id"],
	unarchive: ["id"],
	tag: ["id", "tags"],
	untag: ["id", "tags"],
	login: ["email"],
	changePassword: ["id"],
	emailLinkStart: ["email"],
	passwordResetStart: ["email"],
	emailVerifyStart: ["email"],
	changeEmail: ["id", "email"],
	apiKeyCreate: ["scopes", "expiresAt"],
	apiKeyRevoke: ["id"],
	sessionRevoke: ["id"],
	totpStart: ["id"],
	totpConfirm: ["id"],
	totpStop: ["id"],
	totpRecovery: ["id"],
};

/**
 * The sensitive keys the input of `spec`, a standard use case, takes, each
 * with the path of what is sensitive in it. The core holds the same when the
 * use case is declared.
 */
export function sensitiveInputOf(
	spec: Json,
	scope: Scope,
): ReadonlyMap<string, string> {
	const generic = String(spec.generic);
	const found = new Map<string, string>();
	const add = (key: string, path = key) => found.set(key, path);
	const options = optionsOf(spec);
	for (const key of OWN_SECRETS[generic] ?? []) add(key);
	// The input of an import is the file, which holds what its columns do, and
	// that of its run the transfer: none is a key of the entity.
	if (generic === "import" || generic === "importRun") {
		if (generic === "import" && transfersSecret(spec, scope)) add("content");
		return found;
	}
	if (generic === "logout" && options.sessions !== undefined) {
		add("refreshToken");
	}
	const coded = options.code === true;
	if (generic === "emailVerifyFinish") add(coded ? "code" : "token");
	const repository = scope.decls.get(String(spec.repository));
	const entity = scope.decls.get(String(repository?.spec.entity));
	if (entity?.kind !== "entity") return found;
	if (
		generic === "oauthLinkStart" &&
		Array.isArray(entity.spec.plugins) &&
		entity.spec.plugins.includes("authenticatable")
	) {
		add("currentPassword");
	}
	const sensitive = sensitiveKeysOf(entity, scope);
	const makes = makesEntity(spec);
	for (const key of [
		...(ENTITY_KEYS[generic] ?? []),
		...(generic === "emailVerifyFinish" && coded ? ["email"] : []),
		// A natural key is an id the entity does not make: the input gives it.
		...(makes && entity.spec.id === "key" ? ["id"] : []),
	]) {
		if (!sensitive.has(key)) continue;
		if (key !== "version" || entity.spec.versioned === true) add(key);
	}
	if (!makes && generic !== "update") return found;
	const { out } = notInInput(spec, entity, scope);
	const fields = fieldsOfDecl(entity) ?? {};
	const changes = new Set(changeKeysOf(entity));
	for (const key of new Set([...Object.keys(fields), ...sensitive])) {
		// `update` takes the change keys, and none that is sensitive itself.
		if (out.has(key) || (!makes && (!changes.has(key) || sensitive.has(key)))) {
			continue;
		}
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
		if (field === undefined) add(key);
		else if (!isTaken(field, scope)) continue;
		else if (holdsEntity(field, scope)) {
			// It is given by its id.
			if (sensitive.has(key)) add(`${key}Id`);
		} else {
			const path = sensitive.has(key)
				? key
				: sensitivePathIn({ [key]: field }, scope);
			if (path !== undefined) add(key, path);
		}
	}
	return found;
}

/**
 * The keys that `entity` derives from what the input of `spec`, a `create` or
 * a `register`, gives: leaving one out of the input does not keep the caller
 * from choosing it. One the use case sets is never derived.
 */
export function derivedFromInput(
	spec: Json,
	entity: Decl,
	scope: Scope,
): ReadonlySet<string> {
	const reached = new Set<string>();
	const derive = Object.entries(deriveOf(entity.spec));
	if (derive.length === 0) return reached;
	const fields = fieldsOfDecl(entity) ?? {};
	const { set, out } = notInInput(spec, entity, scope);
	const taken = new Set(
		Object.entries(fields)
			.filter(([key, field]) => !out.has(key) && isTaken(field, scope))
			.map(([key]) => key),
	);
	for (let found = true; found; ) {
		found = false;
		for (const [key, source] of derive) {
			if (taken.has(key) || reached.has(key) || set.has(key)) continue;
			const root = Object.hasOwn(fields, source)
				? source
				: (source.split(".")[0] as string);
			if (!taken.has(root) && !reached.has(root)) continue;
			reached.add(key);
			found = true;
		}
	}
	return new Set([
		...reached,
		// Taken when the input gives it, derived when it does not.
		...derive.map(([key]) => key).filter((key) => taken.has(key)),
	]);
}

/** The keys the tokens of a standard use case are made from, and that of its token version. */
export function tokenKeysOf(spec: Json): { made: string[]; version: string[] } {
	const { token } = optionsOf(spec);
	if (!isObject(token)) return { made: [], version: [] };
	const issues = [
		"login",
		"refresh",
		"emailLinkFinish",
		"oauthCallback",
		"loginVerify",
	].includes(String(spec.generic));
	return {
		made: issues
			? stringsOf([
					token.scopesFrom,
					...(isObject(token.claims) ? Object.values(token.claims) : []),
				])
			: [],
		version: stringsOf([token.versionFrom]),
	};
}

/**
 * Checks that no `register` of `entity` lets its caller choose, through
 * `derive`, a key a token of the entity is made from. It is told on the
 * register, or on the use case of the token when the register is inherited.
 */
export function checkDerivedTokenKeys(
	decl: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	if (entity?.kind !== "entity") return;
	if (Object.keys(deriveOf(entity.spec)).length === 0) return;
	const registers = decl.spec.generic === "register";
	for (const other of scope.decls.values()) {
		if (other.kind !== "useCase") continue;
		const repository = scope.decls.get(String(other.spec.repository));
		if (scope.decls.get(String(repository?.spec.entity)) !== entity) continue;
		const [register, issuer] = registers ? [decl, other] : [other, decl];
		if (register.spec.generic !== "register") continue;
		if (register === other && other.via === undefined) continue;
		const { made, version } = tokenKeysOf(issuer.spec);
		const takes = optionsOf(register.spec).takesTokenKeys === true;
		const reached = derivedFromInput(register.spec, entity, scope);
		const keys = [...version, ...(takes ? [] : made)].filter((key) =>
			reached.has(key),
		);
		if (keys.length === 0) continue;
		invalid(
			registers ? "omit" : "token",
			`The token of "${issuer.name}" is made from ${[...new Set(keys)].map((key) => `"${key}"`).join(", ")}, which "${entity.name}" derives from what the caller of "${register.name}" gives, whether "omit" names it or not: set it in the "values" of "${register.name}".`,
		);
		return;
	}
}

/**
 * By standard `create` and `register` of a complete spec, which holds what it
 * inherits too, the keys of the
 * entity its caller cannot choose: those its options keep out of the input,
 * unless the entity derives them from it.
 */
export function keptFromCaller(
	input: unknown,
): ReadonlyMap<string, readonly string[]> {
	const kept = new Map<string, readonly string[]>();
	if (!isObject(input) || !isObject(input.useCases)) return kept;
	const keeps = Object.values(input.useCases).some(
		(spec) => isObject(spec) && makesEntity(spec) && keptOut(spec).length > 0,
	);
	if (!keeps) return kept;
	const scope = scopeOf(input, {}, []);
	for (const { kind, name, spec } of scope.decls.values()) {
		if (kind !== "useCase" || !makesEntity(spec)) continue;
		const repository = scope.decls.get(String(spec.repository));
		const entity = scope.decls.get(String(repository?.spec.entity));
		if (entity?.kind !== "entity") continue;
		const reached = derivedFromInput(spec, entity, scope);
		const keys = new Set(keptOut(spec).filter((key) => !reached.has(key)));
		if (keys.size > 0) kept.set(name, [...keys].sort());
	}
	return kept;
}
