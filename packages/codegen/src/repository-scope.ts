/**
 * The `scope` of a repository: the key of its entity that holds the tenant
 * and the context key that gives it. Not the scope of `./scope`, which holds
 * the names of the declarations.
 */

import { identityKeysOf, recordPlugin, scalarPluginKeys } from "./catalog";
import { fieldsOfDecl, rootOf } from "./graph";
import type { Field } from "./model";
import { everyStepOf } from "./nested-steps";
import { derivedTenant } from "./record-derive";
import { type Decl, issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { RepositoryScopeSpec, SpecIssue } from "./spec/types";
import { suggestionOf } from "./suggest";
import { repositoriesOfTeam } from "./team";

const SCOPE_KEYS = ["key", "context"];

/** The `scope` of a repository declaration, when it is well formed. */
export function scopeOfRepository(
	decl: Pick<Decl, "spec"> | undefined,
): RepositoryScopeSpec | undefined {
	const given = decl?.spec.scope;
	return isObject(given) &&
		typeof given.key === "string" &&
		typeof given.context === "string" &&
		isIdentifier(given.context)
		? { key: given.key, context: given.context }
		: undefined;
}

const stringsIn = (value: unknown): string[] =>
	(Array.isArray(value) ? value : isObject(value) ? Object.values(value) : [])
		// A dependency or a relation is a name; anything else is reported apart.
		.filter((item): item is string => typeof item === "string");

/** The declarations of properties `type` is made from, itself first. */
function propertyChain(type: string, scope: Scope): Decl[] {
	const chain: Decl[] = [];
	for (let name: unknown = type; typeof name === "string"; ) {
		const decl = scope.decls.get(name);
		if (decl?.kind !== "property" || chain.includes(decl)) break;
		chain.push(decl);
		name = decl.spec.base;
	}
	return chain;
}

/** Whether a field may be absent: by its own modifier, or by its property. */
export function isOptional(field: Field, scope: Scope): boolean {
	if (field.optional || field.kind === "sequence") return true;
	if (field.kind !== "type" || field.list !== undefined) return false;
	if (
		propertyChain(field.type, scope).some((decl) => decl.spec.optional === true)
	) {
		return true;
	}
	const root = rootOf(field.type, scope);
	return root?.kind === "std" && root.info.optional;
}

/** Whether a field holds one text or number; a type that is not known, or opaque, is not refused here. */
export function holdsTextOrNumber(field: Field, scope: Scope): boolean {
	if (field.list !== undefined) return false;
	if (field.kind === "enum") return true;
	// An amount in one currency is an integer; any other is an object.
	if (field.kind === "sequence") return true;
	if (field.kind === "money") return typeof field.currency === "string";
	if (field.kind !== "type") return false;
	const decl = scope.decls.get(field.type);
	if (decl !== undefined && decl.kind !== "property") return false;
	const last = propertyChain(field.type, scope).at(-1);
	if (last?.spec.file !== undefined) return false;
	if (last?.spec.money !== undefined) {
		return (
			isObject(last.spec.money) && typeof last.spec.money.currency === "string"
		);
	}
	const root = rootOf(field.type, scope);
	return (
		root?.kind !== "std" ||
		["string", "number", "integer"].includes(root.info.schemaType)
	);
}

/** Checks the `scope` of a repository of `entity`, as `repositoryOf` does. */
export function checkRepositoryScope(
	decl: Decl,
	entity: Decl | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const given = decl.spec.scope;
	if (given === undefined) return;
	const path = ["repositories", decl.name, "scope"];
	const invalid = (message: string, key?: string): void => {
		issues.push(
			issue(
				key === undefined ? path : [...path, key],
				"invalid_scope",
				message,
			),
		);
	};
	if (!isObject(given)) {
		invalid(
			'Expected { "key", "context" }: the key of the entity holding the tenant and the context key giving it, e.g. { "key": "projectId", "context": "projectId" }.',
		);
		return;
	}
	const unknown = Object.keys(given).filter((key) => !SCOPE_KEYS.includes(key));
	for (const key of unknown) {
		issues.push(
			issue(
				[...path, key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: key, context.`,
				{ name: key, among: SCOPE_KEYS.filter((name) => !(name in given)) },
			),
		);
	}
	const { key, context } = given;
	if (
		typeof context !== "string" ||
		!isIdentifier(context) ||
		context === "__proto__"
	) {
		invalid(
			'"context" is required: an identifier, the key of the context of the call that gives the tenant.',
			"context",
		);
	}
	if (typeof key !== "string") {
		invalid(
			'"key" is required: the key of the entity that holds the tenant.',
			"key",
		);
		return;
	}
	if (entity === undefined) return;
	if (identityKeysOf(entity.spec).includes(key)) {
		invalid(
			`"${key}" is an identity key of "${entity.name}"; a tenant is held by a key of its own.`,
			"key",
		);
		return;
	}
	const derived = derivedTenant(entity, key);
	if (derived !== undefined) {
		invalid(derived, "key");
		return;
	}
	const fields = fieldsOfDecl(entity) ?? {};
	const plugins = stringsIn(entity.spec.plugins);
	const pluginKeys = plugins.flatMap((name) => recordPlugin(name)?.keys ?? []);
	const scalars = new Set([
		...Object.entries(fields)
			.filter(
				([, field]) =>
					!isOptional(field, scope) && holdsTextOrNumber(field, scope),
			)
			.map(([name]) => name),
		...plugins.flatMap(scalarPluginKeys),
	]);
	if (scalars.has(key)) {
		// The unique keys of an entity hold inside one key, so `app.migrate`
		// refuses two. The first repository declared says which.
		for (const other of scope.decls.values()) {
			if (other === decl) break;
			const otherKey = scopeOfRepository(other)?.key;
			if (
				other.kind !== "repository" ||
				other.spec.entity !== entity.name ||
				otherKey === undefined ||
				otherKey === key ||
				!scalars.has(otherKey)
			) {
				continue;
			}
			invalid(
				`"${other.name}", another repository of "${entity.name}", has the scope key "${otherKey}", so the unique keys cannot hold for both: give them the same key.`,
				"key",
			);
			break;
		}
		return;
	}
	if (Object.hasOwn(fields, key) || pluginKeys.includes(key)) {
		invalid(
			`"${key}" must be a required key of "${entity.name}" holding a text or a number, not an optional one, an entity, a record or a list.`,
			"key",
		);
		return;
	}
	// A malformed field is left out of `fields`, and reported where it is.
	if (isObject(entity.spec.fields) && Object.hasOwn(entity.spec.fields, key)) {
		return;
	}
	issues.push(
		issue(
			[...path, "key"],
			"unknown_scope_key",
			`"${key}" is not a key of "${entity.name}". Keys that can hold a tenant: ${[...scalars].join(", ") || "none"}.`,
			{ name: key, among: scalars },
		),
	);
}

/** The dependencies a use case declaration has, by name of declaration. */
function dependenciesOf(decl: Decl, scope: Scope): string[] {
	const { spec } = decl;
	if (spec.generic === undefined) return stringsIn(spec.dependencies);
	const options = isObject(spec.options) ? spec.options : {};
	const token = isObject(options.token) ? options.token : {};
	return [
		// `logout` reads its repository only to end the sessions of a version.
		...(typeof spec.repository === "string" &&
		(spec.generic !== "logout" || token.versionFrom !== undefined) &&
		// These read nothing.
		spec.generic !== "emailLinkStart" &&
		spec.generic !== "passwordResetStart" &&
		spec.generic !== "emailVerifyStart"
			? [spec.repository]
			: []),
		...stringsIn([
			options.sessions,
			options.links,
			options.factors,
			options.identities,
		]),
		...stringsIn(options.dependencies),
		...repositoriesOfTeam(spec, scope),
	];
}

/**
 * The context keys `dependencies` need, each with the dependency that brings
 * it: those of the scoped repositories among them, of their relations and of
 * the use cases they call, at any depth, as the core finds them.
 */
function scopeContextOf(
	dependencies: ReadonlyMap<string, Decl>,
	scope: Scope,
): Map<string, string> {
	const required = new Map<string, string>();
	const seen = new Set<Decl>();
	const visit = (decl: Decl | undefined, from: string): void => {
		if (decl === undefined || seen.has(decl)) return;
		seen.add(decl);
		let next: string[] = [];
		if (decl.kind === "repository") {
			const context = scopeOfRepository(decl)?.context;
			if (context !== undefined && !required.has(context)) {
				required.set(context, from);
			}
			next = stringsIn(decl.spec.relations);
		} else if (decl.kind === "useCase") {
			const { contextKey } = decl;
			if (contextKey !== undefined && !required.has(contextKey)) {
				required.set(contextKey, from);
			}
			next = dependenciesOf(decl, scope);
		}
		for (const name of next) visit(scope.decls.get(name), from);
	};
	for (const [name, decl] of dependencies) visit(decl, name);
	return required;
}

/**
 * The context keys a delete of `repository` needs beyond its own: those of
 * the scoped repositories under it by `parents`, at any depth, each with the
 * child that has it. The core reads the children of a delete in the tenant
 * of the call. A child whose parent is the tenant itself (its scope key
 * holds the id of the parent) needs none. A repository is walked once for
 * each set of keys already given, however many paths lead to it.
 */
function cascadeContextOf(repository: Decl, scope: Scope): Map<string, string> {
	const required = new Map<string, string>();
	const seen = new Set<string>();
	const visit = (parent: Decl, given: ReadonlySet<string>): void => {
		const state = JSON.stringify([parent.name, ...given]);
		if (seen.has(state)) return;
		seen.add(state);
		for (const child of scope.decls.values()) {
			if (child.kind !== "repository" || child === repository) continue;
			if (!isObject(child.spec.parents)) continue;
			for (const [key, link] of Object.entries(child.spec.parents)) {
				if (!isObject(link) || link.repository !== parent.name) continue;
				const tenant = scopeOfRepository(child);
				let known = given;
				if (tenant !== undefined && !given.has(tenant.context)) {
					if (parent === repository && key === tenant.key) {
						known = new Set([...given, tenant.context]);
					} else required.set(tenant.context, child.name);
				}
				if (link.onDelete === "cascade") {
					visit(child, known);
				}
			}
		}
	};
	const own = scopeOfRepository(repository)?.context;
	visit(repository, new Set(own === undefined ? [] : [own]));
	return required;
}

/** The repositories the steps of a use case delete from, by the name of the dependency. */
function deletedIn(decl: Decl): string[] {
	return stringsIn(
		everyStepOf(decl.spec.implementation).map(({ step }) => step.delete),
	);
}

/** Every context key that gives a tenant to a use case: of what it depends on, and of what its deletes reach. */
export function tenantContextsOf(
	decl: Decl,
	scope: Scope,
): ReadonlySet<string> {
	const keys = new Set<string>();
	const seen = new Set<Decl>();
	const visit = (found: Decl | undefined): void => {
		if (found?.kind !== "useCase" || seen.has(found)) return;
		seen.add(found);
		const named = new Map<string, Decl>();
		for (const name of dependenciesOf(found, scope)) {
			const dependency = scope.decls.get(name);
			if (dependency !== undefined) named.set(name, dependency);
		}
		for (const key of scopeContextOf(named, scope).keys()) keys.add(key);
		const { dependencies, generic, repository } = found.spec;
		const deleted =
			generic === undefined
				? deletedIn(found).map((name) =>
						isObject(dependencies) ? dependencies[name] : undefined,
					)
				: generic === "delete"
					? [repository]
					: [];
		for (const name of stringsIn(deleted)) {
			const from = scope.decls.get(name);
			if (from?.kind !== "repository") continue;
			for (const key of cascadeContextOf(from, scope).keys()) keys.add(key);
		}
		for (const dependency of named.values()) visit(dependency);
	};
	visit(decl);
	return keys;
}

/**
 * The context keys a use case requires that a delivery through its command
 * could never give: the command hands it only the keys both declare, so a key
 * the command does not declare, or declares optional and `given` leaves out,
 * is missing at every run.
 */
export function unhandedContextKeys(
	ofUseCase: Readonly<Record<string, Field>>,
	ofCommand: Readonly<Record<string, Field>>,
	given: object,
	scope: Scope,
): string[] {
	return Object.entries(ofUseCase)
		.filter(([key, field]) => {
			if (isOptional(field, scope)) return false;
			if (!Object.hasOwn(ofCommand, key)) return true;
			return (
				isOptional(ofCommand[key] as Field, scope) && !Object.hasOwn(given, key)
			);
		})
		.map(([key]) => key);
}

/**
 * `invalid_access`: an `access.tenant` whose context key is not the one the
 * scoped repositories the use case reaches read, as the core refuses it.
 * The caller would be checked in one tenant and the data read in another. A
 * use case that reaches none may name any key; one that reaches repositories
 * scoped by two keys cannot be checked in one tenant.
 */
export function checkTenantAccess(
	decl: Decl,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { access } = decl.spec;
	if (!isObject(access) || !isObject(access.tenant)) return;
	const { context } = access.tenant;
	if (typeof context !== "string" || context === "") return;
	const named = new Map<string, Decl>();
	for (const name of dependenciesOf(decl, scope)) {
		const dependency = scope.decls.get(name);
		if (dependency !== undefined) named.set(name, dependency);
	}
	const keys = [...scopeContextOf(named, scope).keys()];
	if (keys.length === 0 || (keys.length === 1 && keys[0] === context)) return;
	const at = ["useCases", decl.name, "access", "tenant", "context"];
	// A key the context does not have is already reported there.
	if (issues.some(({ path }) => path.join(".") === at.join("."))) return;
	const listed = keys.map((key) => `"${key}"`).join(" and ");
	issues.push(
		issue(
			at,
			"invalid_access",
			keys.length > 1
				? `"tenant" checks the caller in one tenant, but the scoped repositories "${decl.name}" reaches read it from the context keys ${listed}: give them one context key.`
				: `"tenant" reads the tenant from the context key "${context}", but the scoped repositories "${decl.name}" reaches read it from ${listed}: name that key.`,
		),
	);
}

/**
 * Checks that a use case with these `dependencies` declares, as required
 * keys of its context, the ones their scoped repositories need.
 */
export function checkScopeContext(
	decl: Decl,
	dependencies: ReadonlyMap<string, Decl>,
	context: Readonly<Record<string, Field>> | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const required = scopeContextOf(dependencies, scope);
	for (const name of deletedIn(decl)) {
		const repository = dependencies.get(name);
		if (repository?.kind !== "repository") continue;
		for (const key of cascadeContextOf(repository, scope).keys()) {
			if (!required.has(key)) required.set(key, name);
		}
	}
	const declared = context ?? {};
	const path = ["useCases", decl.name, "context"];
	// Where a key of the context is written: a blueprint by name has it elsewhere.
	const at = (key: string): string[] =>
		isObject(decl.spec.context) ? [...path, "fields", key] : path;
	for (const [key, dependency] of required) {
		const field = Object.hasOwn(declared, key) ? declared[key] : undefined;
		if (field !== undefined && !isOptional(field, scope)) continue;
		const needs = `"${dependency}" needs the context key "${key}", which scopes a repository`;
		if (field !== undefined) {
			issues.push(
				issue(
					at(key),
					"missing_scope_context",
					`${needs}: make it a required key, as it may be absent here.`,
				),
			);
			continue;
		}
		const close = suggestionOf(
			key,
			Object.keys(declared).filter((name) => !required.has(name)),
		);
		issues.push(
			close === undefined
				? issue(
						path,
						"missing_scope_context",
						`${needs}: declare it in "context" as a required key.`,
					)
				: {
						path: at(close),
						code: "missing_scope_context",
						message: `${needs}, and the context declares "${close}". Did you mean "${key}"?`,
						suggestion: key,
					},
		);
	}
}

/** The options of a standard use case that name keys of the entity, which cannot name the one of the scope. */
const KEYED_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	create: ["omit", "values", "computed"],
	teamCreate: ["omit", "values", "computed"],
	register: ["omit", "values", "computed"],
	list: ["where"],
	report: ["where"],
};

/**
 * What a standard use case of a scoped repository refuses when it is
 * declared: an option that says where the tenant comes from, which is always
 * the context, and `restore` without the action that reads a deleted entity.
 */
export function checkGenericScope(
	decl: Decl,
	repository: Decl | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (repository?.kind !== "repository") return;
	const path = ["useCases", decl.name];
	const generic = String(decl.spec.generic);
	const options = isObject(decl.spec.options) ? decl.spec.options : {};
	const owner = isObject(options.owner) ? options.owner : {};
	if (generic === "delete") {
		for (const [key, child] of cascadeContextOf(repository, scope)) {
			// The context key of the owner is in the context too.
			if (owner.context === key) continue;
			issues.push(
				issue(
					[...path, "repository"],
					"missing_scope_context",
					`Deleting from "${repository.name}" reads its children in "${child}", which the context key "${key}" scopes, and "delete" declares only the context key of the scope of "${repository.name}": write the use case with steps and declare "${key}" in its "context".`,
				),
			);
		}
	}
	const tenant = scopeOfRepository(repository);
	if (tenant === undefined) return;
	if (
		(owner.key ?? "ownerId") === tenant.key &&
		typeof owner.context === "string" &&
		owner.context !== tenant.context
	) {
		issues.push(
			issue(
				[...path, "options", "owner"],
				"invalid_generic_option",
				`"${tenant.key}" is the scope key of "${repository.name}", which the context key "${tenant.context}" gives, so "${owner.context}" cannot say who owns it: leave "owner" out, or name another key.`,
			),
		);
	}
	const keyed = Object.hasOwn(KEYED_OPTIONS, generic)
		? (KEYED_OPTIONS[generic] as readonly string[])
		: [];
	for (const option of keyed) {
		const value = options[option];
		const named = Array.isArray(value)
			? value.includes(tenant.key)
			: isObject(value) && Object.hasOwn(value, tenant.key);
		if (!named) continue;
		issues.push(
			issue(
				[...path, "options", option],
				"invalid_generic_option",
				`"${tenant.key}" is the scope key of "${repository.name}", which the context key "${tenant.context}" always gives: leave it out of "${option}".`,
			),
		);
	}
	// With an owner, the options check the same action.
	if (
		generic === "restore" &&
		options.owner === undefined &&
		repository.spec.actions !== undefined &&
		!stringsIn(repository.spec.actions).includes("exists")
	) {
		issues.push(
			issue(
				[...path, "repository"],
				"generic_requires_action",
				`"restore" needs the action "exists" in the actions of "${repository.name}", which has a scope, to read the deleted entity in its tenant.`,
			),
		);
	}
}
