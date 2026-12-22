/**
 * The keys of an entity whose value the caller of a standard `create`,
 * `register` or `teamCreate` chooses: those its input takes, and those the entity derives
 * from them. The rules are those the core holds at declaration.
 */
import { keysOfApiKey } from "./api-key";
import { identityKeysOf } from "./catalog";
import { fieldsOfDecl } from "./graph";
import { deriveOf } from "./record-derive";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const optionsOf = ({ options }: Json): Json =>
	isObject(options) ? options : {};

/** Whether the standard use case makes an entity from its input. */
export const makesEntity = ({ generic }: Json): boolean =>
	["create", "register", "apiKeyCreate", "teamCreate"].includes(
		String(generic),
	);

/** The keys the options of a `create` or a `register` keep out of its input. */
export function keptOut(spec: Json): string[] {
	const { omit, computed, values } = optionsOf(spec);
	return [
		...stringsOf(omit),
		...stringsOf(computed),
		...(isObject(values) ? Object.keys(values) : []),
	];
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
	const { omit, computed, values, owner } = optionsOf(spec);
	const held = scope.decls.get(String(spec.repository))?.spec.scope;
	const set = new Set<unknown>([
		...keysOfApiKey(spec),
		...stringsOf(computed),
		...(isObject(values) ? Object.keys(values) : []),
		...(isObject(owner) ? [owner.key ?? "ownerId"] : []),
		...(isObject(held) ? [held.key] : []),
	]);
	const out = new Set<unknown>([
		...set,
		...stringsOf(omit),
		...identityKeysOf(entity.spec),
	]);
	const taken = new Set(
		Object.entries(fields)
			.filter(([key, field]) => {
				if (out.has(key) || field.kind === "sequence") return false;
				// Neither a list of entities nor one that may be absent is loaded.
				const entities =
					field.kind === "type" &&
					scope.decls.get(field.type)?.kind === "entity";
				return !(entities && (field.list !== undefined || field.optional));
			})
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
function tokenKeysOf(spec: Json): { made: string[]; version: string[] } {
	const { token } = optionsOf(spec);
	if (!isObject(token)) return { made: [], version: [] };
	const issues = ["login", "refresh", "emailLinkFinish"].includes(
		String(spec.generic),
	);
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
