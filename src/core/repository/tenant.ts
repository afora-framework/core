import { throughAudit } from "../audit/audited";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isIdValue } from "../entity/id";
import type { IdValue } from "../entity/types/id.interface";
import type { ExecutionScope } from "../use-case/scope";
import { holds, parseWhere } from "./conditions";
import {
	InvalidRepositoryDeclaration,
	RepositoryScopeRequired,
	TenantMismatch,
} from "./exceptions";
import {
	assertScopes,
	contextOf,
	findState,
	type RepositoryState,
} from "./state";
import type { ProviderQuery } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import { membersOf } from "./wrap";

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

/**
 * What a text cannot hold to be a tenant: a lone surrogate, which a database
 * may store as U+FFFD, the same for all, or a NUL, which not every one stores.
 */
const UNSTORABLE = /[\0\ud800-\udfff]/u;

/**
 * The value the context of `scope` gives the repository of `state`, if any: a
 * number, or a text every database stores and compares as it is.
 */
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
	if (!isIdValue(value) || value === "") return undefined;
	return typeof value === "string" && UNSTORABLE.test(value)
		? undefined
		: value;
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

/**
 * `where`, of a query of `entity`, with the condition of `tenant`; `undefined`
 * when its own condition on that key leaves the tenant out, which matches nothing.
 */
export function tenantWhere(
	entity: AnyRepositoryEntity,
	where: ProviderQuery["where"],
	{ key, value }: Tenant,
): NonNullable<ProviderQuery["where"]> | undefined {
	if (where !== undefined && Object.hasOwn(where, key)) {
		const given = parseWhere(entity, { [key]: where[key] }).all.get(key);
		if (given === undefined || !holds(given, value)) return undefined;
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
		? throughAudit(state, scope)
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
	return throughAudit(state, scope);
}

/**
 * `provider` as a call of `tenant` uses it, the methods written by hand
 * included: every read gets the condition of the tenant, and every write
 * checks the row it is given and carries the tenant in `context.scope`, by
 * which the provider checks the row it holds. Its other members (`migrate`,
 * `close`, those of its class) work over the rows of every tenant, so reading
 * one throws: a class that needs them uses the provider it was declared with,
 * by its own reference.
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
		{ entity }: RepositoryContext,
		query: Query | undefined,
	): Query | undefined => {
		const where = tenantWhere(entity, query?.where, tenant);
		return where === undefined ? undefined : ({ ...query, where } as Query);
	};
	const { aggregate, increment, patch, transaction, writeMany } = provider;
	const target: Partial<IRepositoryProvider> = {
		async findOne(context, query) {
			const own = narrowed(context, query);
			return own && provider.findOne(scoped(context), own);
		},
		async findMany(context, query) {
			const own = narrowed(context, query);
			return own ? provider.findMany(scoped(context), own) : [];
		},
		async count(context, query) {
			const own = narrowed(context, query);
			return own ? provider.count(scoped(context), own) : 0;
		},
		...(typeof aggregate === "function"
			? {
					async aggregate(context, query, aggregation) {
						const own = narrowed(context, query);
						// Of no tenant, there are no rows: what a query that matches none gives.
						return aggregate.call(
							provider,
							scoped(context),
							own ?? { ...query, where: { [tenant.key]: { in: [] } } },
							aggregation,
						);
					},
				}
			: {}),
		async insert(context, data) {
			assertTenant(name, tenant, data);
			return provider.insert(scoped(context), data);
		},
		async update(context, data, options) {
			assertTenant(name, tenant, data);
			return provider.update(scoped(context), data, options);
		},
		async remove(context, id, options) {
			return provider.remove(scoped(context), id, options);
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
		...(typeof patch === "function"
			? {
					async patch(context, id, set, options) {
						const cleared = options?.clear?.includes(tenant.key) === true;
						if (cleared || Object.hasOwn(set, tenant.key)) {
							throw new TenantMismatch({
								source: name,
								details: { key: tenant.key, id },
							});
						}
						const where = tenantWhere(context.entity, options?.where, tenant);
						if (where === undefined) return undefined;
						return patch.call(provider, scoped(context), id, set, {
							...options,
							where,
						});
					},
				}
			: {}),
		...(typeof writeMany === "function"
			? {
					async writeMany(context, query, write) {
						const { clear, deltas = {}, set = {} } = write;
						if (
							clear?.includes(tenant.key) ||
							Object.hasOwn(set, tenant.key) ||
							Object.hasOwn(deltas, tenant.key)
						) {
							throw new TenantMismatch({
								source: name,
								details: { key: tenant.key },
							});
						}
						const own = narrowed(context, query);
						if (own === undefined) return { count: 0 };
						return writeMany.call(provider, scoped(context), own, write);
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
	Object.defineProperty(target, "capabilities", {
		get: () => provider.capabilities,
		enumerable: true,
	});
	for (const [member, descriptor] of membersOf(provider)) {
		if (
			typeof member !== "string" ||
			member === "constructor" ||
			Object.hasOwn(target, member) ||
			(descriptor.get === undefined && descriptor.value === undefined)
		) {
			continue;
		}
		Object.defineProperty(target, member, {
			get: () => {
				throw new InvalidRepositoryDeclaration({
					source: name,
					details: {
						reason: `"${member}" of the provider does not keep tenants apart, so a repository with a scope does not give it: to work over every tenant, use the provider itself, by the reference it was declared with.`,
					},
				});
			},
		});
	}
	return Object.freeze(target) as IRepositoryProvider;
}

/**
 * Why `given` cannot take the place of the repository `declared`: it is a
 * repository (not a fake, a plain object of methods) and leaves no entry of
 * the writes `declared` audits, or does not keep apart
 * the tenants `declared`, or a repository of its relations at any depth,
 * does. `undefined` when it can.
 */
export function scopeLostBy(
	declared: object,
	given: unknown,
): string | undefined {
	// By pair: another path may reach the same repository beside another one.
	const seen = new Map<RepositoryState, Set<RepositoryState>>();
	const visit = (
		own: RepositoryState,
		other: RepositoryState,
	): string | undefined => {
		const compared = seen.get(own) ?? new Set<RepositoryState>();
		if (own === other || compared.has(other)) return undefined;
		seen.set(own, compared.add(other));
		const { scope } = own;
		if (
			scope !== undefined &&
			(other.scope?.key !== scope.key || other.scope.context !== scope.context)
		) {
			return `"${own.name}" has the scope { key: "${scope.key}", context: "${scope.context}" }, and the repository given in its place does not: give one of the same scope, or an object of some of its methods.`;
		}
		for (const [entity, related] of own.relations) {
			const otherRelated = other.relations.get(entity);
			const lost = otherRelated && visit(related, otherRelated);
			if (lost !== undefined) return lost;
		}
		return undefined;
	};
	const own = findState(declared);
	const other = findState(given);
	if (own?.audit === "writes" && other && other.audit !== "writes") {
		return `"${own.name}" has audit: true, and the repository given in its place does not: give one that has it, or an object of some of its methods.`;
	}
	return own && other && visit(own, other);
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
