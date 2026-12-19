import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isIdValue } from "../entity/id";
import type { IdValue } from "../entity/types/id.interface";
import { type ExecutionScope, scopedProvider } from "../use-case/scope";
import { RepositoryScopeRequired, TenantMismatch } from "./exceptions";
import { isMembership } from "./query";
import { assertScopes, contextOf, type RepositoryState } from "./state";
import type { ProviderQuery } from "./types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import { forwardProvider } from "./wrap";

/** The key that scopes a repository, with its value in the call. */
export interface Tenant {
	readonly key: string;
	readonly value: IdValue;
}

/**
 * The scope of work over the rows of every tenant, by identity: only
 * `app.migrate` uses it. A scope made from it (a spread) is not it.
 */
export const EVERY_TENANT: ExecutionScope = Object.freeze({
	providers: new Map(),
});

/** The value the context of `scope` gives the repository of `state`, if any. */
function valueIn(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): IdValue | undefined {
	const context = scope?.context;
	const name = state.scope?.context;
	if (name === undefined || typeof context !== "object" || context === null) {
		return undefined;
	}
	if (!Object.hasOwn(context, name)) return undefined;
	const value = (context as Readonly<Record<string, unknown>>)[name];
	return isIdValue(value) && value !== "" ? value : undefined;
}

/** Whether a call of `scope` can use the repository of `state`. */
export function hasTenant(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): boolean {
	return (
		state.scope === undefined ||
		scope === EVERY_TENANT ||
		valueIn(state, scope) !== undefined
	);
}

/**
 * The tenant of a call to the repository of `state`; `undefined` when it
 * declares no `scope`, and for `EVERY_TENANT`. Throws
 * `RepositoryScopeRequired` when the call gives no value.
 */
export function tenantOf(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): Tenant | undefined {
	if (state.scope === undefined || scope === EVERY_TENANT) return undefined;
	const value = valueIn(state, scope);
	if (value === undefined) {
		throw new RepositoryScopeRequired({
			source: state.name,
			details: state.scope,
		});
	}
	return { key: state.scope.key, value };
}

/** Throws `TenantMismatch` when `data`, a row or the value of an entity, is not of `tenant`. */
export function assertTenant(
	source: string,
	tenant: Tenant | undefined,
	data: RepositoryData,
): void {
	if (tenant === undefined || data[tenant.key] === tenant.value) return;
	throw new TenantMismatch({
		source,
		details: {
			key: tenant.key,
			...(isIdValue(data.id) ? { id: data.id } : {}),
		},
	});
}

/** `where` with the condition of `tenant`; `undefined` when it asks for another one, which matches nothing. */
export function tenantWhere(
	where: ProviderQuery["where"],
	{ key, value }: Tenant,
): NonNullable<ProviderQuery["where"]> | undefined {
	if (where !== undefined && Object.hasOwn(where, key)) {
		const given: unknown = where[key];
		const held = isMembership(given)
			? given.in.includes(value)
			: given === value;
		if (!held) return undefined;
	}
	return { ...where, [key]: value };
}

/** What a call uses of one scoped repository. */
interface TenantView {
	readonly context: RepositoryContext;
	readonly provider: IRepositoryProvider;
}
const views = new WeakMap<ExecutionScope, Map<RepositoryState, TenantView>>();

function viewOfCall(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): TenantView {
	const known = scope && views.get(scope)?.get(state);
	if (known) return known;
	const tenant = tenantOf(state, scope) as Tenant;
	const provider = unfilteredProviderOf(state, scope);
	const view: TenantView = {
		context: Object.freeze({
			...contextOf(state),
			scope: Object.freeze(tenant),
		}),
		provider: tenantProvider(state.name, provider, tenant),
	};
	// `tenantOf` throws without a scope, so there is one to keep the view by.
	const key = scope as ExecutionScope;
	const ofScope = views.get(key) ?? new Map<RepositoryState, TenantView>();
	views.set(key, ofScope.set(state, view));
	return view;
}

/** The context the provider gets from a call of `scope`: with the tenant, for a scoped repository. */
export function callContextOf(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): RepositoryContext {
	return state.scope === undefined || scope === EVERY_TENANT
		? contextOf(state)
		: viewOfCall(state, scope).context;
}

/** The provider a call of `scope` reads and writes through: that of its tenant, for a scoped repository. */
export function callProviderOf(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): IRepositoryProvider {
	return state.scope === undefined || scope === EVERY_TENANT
		? scopedProvider(scope, state.provider)
		: viewOfCall(state, scope).provider;
}

/**
 * The provider of a call, whose reads are not filtered by the tenant: only
 * for a read whose rows are then checked with `assertTenant`.
 */
export function unfilteredProviderOf(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): IRepositoryProvider {
	if (state.scope !== undefined) assertScopes(state.name, state.provider);
	return scopedProvider(scope, state.provider);
}

/**
 * `provider` as a call of `tenant` uses it, the methods written by hand
 * included: every read gets the condition of the tenant, and every write
 * checks the row it is given and carries the tenant in `context.scope`, by
 * which the provider checks the row it holds.
 */
function tenantProvider(
	name: string,
	provider: IRepositoryProvider,
	tenant: Tenant,
): IRepositoryProvider {
	const scoped = (context: RepositoryContext): RepositoryContext =>
		context.scope?.value === tenant.value && context.scope.key === tenant.key
			? context
			: Object.freeze({ ...context, scope: tenant });
	const narrowed = <Query extends ProviderQuery>(
		query: Query | undefined,
	): Query | undefined => {
		const where = tenantWhere(query?.where, tenant);
		return where === undefined ? undefined : ({ ...query, where } as Query);
	};
	const { increment, transaction } = provider;
	const target: Partial<IRepositoryProvider> = {
		async findOne(context, query) {
			const own = narrowed(query);
			return own && provider.findOne(scoped(context), own);
		},
		async findMany(context, query) {
			const own = narrowed(query);
			return own ? provider.findMany(scoped(context), own) : [];
		},
		async count(context, query) {
			const own = narrowed(query);
			return own ? provider.count(scoped(context), own) : 0;
		},
		async insert(context, data) {
			assertTenant(name, tenant, data);
			return provider.insert(scoped(context), data);
		},
		async update(context, data, options) {
			assertTenant(name, tenant, data);
			return provider.update(scoped(context), data, options);
		},
		async remove(context, id) {
			return provider.remove(scoped(context), id);
		},
		...(typeof increment === "function"
			? {
					async increment(context, id, deltas, options) {
						const { create, set } = options ?? {};
						if (create !== undefined) assertTenant(name, tenant, create);
						if (
							Object.hasOwn(deltas, tenant.key) ||
							(set !== undefined && Object.hasOwn(set, tenant.key))
						) {
							throw new TenantMismatch({
								source: name,
								details: { key: tenant.key, id },
							});
						}
						return increment.call(
							provider,
							scoped(context),
							id,
							deltas,
							options,
						);
					},
				}
			: {}),
		...(typeof transaction === "function"
			? {
					transaction: (run) =>
						transaction.call(provider, (child) =>
							run(tenantProvider(name, child, tenant)),
						) as never,
				}
			: {}),
	} satisfies Partial<IRepositoryProvider>;
	forwardProvider(target as Record<PropertyKey, unknown>, provider);
	return Object.freeze(target) as IRepositoryProvider;
}

/**
 * The context keys a call needs to use the repository of `state`, with the
 * field of the entity each one is the value of: that of its scope, and of
 * the repositories of its relations, at any depth. What its `delete`
 * cascades to is only known to an application, and checked by the delete.
 */
export function scopeKeysOf(
	state: RepositoryState,
): ReadonlyMap<string, BlueprintField> {
	const keys = new Map<string, BlueprintField>();
	const seen = new Set<RepositoryState>();
	const visit = (current: RepositoryState): void => {
		if (seen.has(current)) return;
		seen.add(current);
		const { scope } = current;
		if (scope !== undefined && !keys.has(scope.context)) {
			keys.set(
				scope.context,
				current.entity.blueprint.properties[scope.key] as BlueprintField,
			);
		}
		for (const related of current.relations.values()) visit(related);
	};
	visit(state);
	return keys;
}
