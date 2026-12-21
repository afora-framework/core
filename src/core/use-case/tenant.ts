import { blueprintBuilderOf } from "../blueprint/blueprint";
import { fieldOf } from "../blueprint/callable";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { findState } from "../repository/state";
import { scopeKeysOf } from "../repository/tenant";
import { isOptionalField } from "./target";
import type { AccessDeclaration } from "./types/access.interface";
import type { UseCaseCollection } from "./use-case";

/** A context key the scope of a repository needs, and the dependency that brings it. */
interface RequiredKey {
	readonly dependency: string;
	readonly field: BlueprintField;
}

/**
 * The context keys `dependencies` need for their scoped repositories: those
 * of the repositories, of their relations, and of the use cases among them,
 * whose context is picked from the one of their caller.
 */
function scopeContextOf(
	dependencies: UseCaseCollection,
): ReadonlyMap<string, RequiredKey> {
	const required = new Map<string, RequiredKey>();
	const seen = new Set<unknown>();
	const visit = (collection: UseCaseCollection, from?: string): void => {
		for (const [name, dependency] of Object.entries(collection)) {
			if (seen.has(dependency)) continue;
			seen.add(dependency);
			const origin = from ?? name;
			const state = findState(dependency);
			if (state !== undefined) {
				for (const [key, field] of scopeKeysOf(state)) {
					if (!required.has(key)) {
						required.set(key, { dependency: origin, field });
					}
				}
			} else if (typeof dependency === "function") {
				visit(
					(dependency as { readonly dependencies?: UseCaseCollection })
						.dependencies ?? {},
					origin,
				);
			}
		}
	};
	visit(dependencies);
	return required;
}

/** The context keys that say in which tenant a use case with `dependencies` works. @internal */
export function scopeContextKeysOf(
	dependencies: UseCaseCollection,
): readonly string[] {
	return [...scopeContextOf(dependencies).keys()];
}

/**
 * Why the `access.tenant` of `access` cannot be the tenant of a use case with
 * `dependencies`: the caller is checked in the tenant of `tenant.context`, so
 * the scoped repositories the use case reaches (its own, those of their
 * relations and of the use cases it calls) must read the same context key.
 * `undefined` when they do, or when it reaches none.
 */
export function tenantAccessIssue(
	access: AccessDeclaration | undefined,
	dependencies: UseCaseCollection,
): string | undefined {
	const { tenant } = (access ?? {}) as {
		readonly tenant?: { readonly context: string };
	};
	if (tenant === undefined) return undefined;
	const keys = scopeContextKeysOf(dependencies);
	if (keys.length === 0) return undefined;
	const named = keys.map((key) => `"${key}"`).join(" and ");
	if (keys.length > 1) {
		return `access.tenant checks the caller in one tenant, but the scoped repositories this use case reaches read it from the context keys ${named}: give them one context key.`;
	}
	if (keys[0] === tenant.context) return undefined;
	return `access.tenant reads the tenant from the context key "${tenant.context}", but the scoped repositories this use case reaches read it from ${named}: name that key.`;
}

/**
 * Why a use case of `context` cannot run with `dependencies`: the first
 * context key a scoped repository needs that it does not declare as a
 * required key. `undefined` when it declares them all.
 */
export function missingScopeContext(
	context: AnyBlueprint | undefined,
	dependencies: UseCaseCollection,
): string | undefined {
	for (const [key, { dependency }] of scopeContextOf(dependencies)) {
		const field = declaredField(context, key);
		if (field !== undefined && !isOptionalField(field)) continue;
		return `"${dependency}" needs the context key "${key}", which scopes a repository: declare it in context as a required key.`;
	}
	return undefined;
}

/** The field of `key` in `context`, if it declares one. */
function declaredField(
	context: AnyBlueprint | undefined,
	key: string,
): BlueprintField | undefined {
	return context !== undefined && Object.hasOwn(context.properties, key)
		? (fieldOf(context.properties[key] as BlueprintField) as BlueprintField)
		: undefined;
}

/** `context` with the keys the scoped repositories of `dependencies` need and it does not declare. */
export function withScopeContext(
	context: AnyBlueprint | undefined,
	dependencies: UseCaseCollection,
): AnyBlueprint | undefined {
	const missing = [...scopeContextOf(dependencies)].filter(
		([key]) => declaredField(context, key) === undefined,
	);
	if (missing.length === 0) return context;
	return blueprintBuilderOf()(() => ({
		...context?.properties,
		...Object.fromEntries(missing.map(([key, { field }]) => [key, field])),
	}));
}
