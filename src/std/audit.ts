import { markAppendOnly } from "../core/audit/append-only";
import { repositoryOf } from "../core/repository/repository";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { blueprintOf } from "./blueprint";
import { entityOf } from "./entity";

/**
 * One write of one entity of a repository with `audit: true`: who did what to
 * which, when (`createdAt`), and the keys that changed. No sensitive or
 * encrypted value is in it. Only afora adds one, and nothing changes it.
 *
 * @experimental
 */
export class AuditEntry extends entityOf(
	blueprintOf((ctx) => ({
		/** The name of the entity written, e.g. `"Post"`. */
		entity: ctx.string,
		/** Its id, as text. */
		entityId: ctx.string,
		action: ctx.enumOf(["create", "update", "delete", "restore"]),
		/** The operation called, e.g. `"posts.update"`; none for a write outside a command. */
		operation: ctx.optionalOf(ctx.string),
		/** The use case that wrote; none for a write outside of one. */
		useCase: ctx.optionalOf(ctx.string),
		/**
		 * `caller`: who `principal` names. `anonymous`: a request without one.
		 * `system`: a job, a script or a call inside the process.
		 */
		actor: ctx.enumOf(["caller", "anonymous", "system"]),
		/** The `subject` of the principal, and nothing else of it but `scopes`. */
		principal: ctx.optionalOf(ctx.string),
		/** The scopes the principal held, those of the tenant of the row included. */
		scopes: ctx.listOf(ctx.string),
		/** The name a script gave with `auditedAs`. */
		name: ctx.optionalOf(ctx.string),
		/** The tenant of the row, as text; empty when its repository has no scope. */
		tenant: ctx.string,
		/** What changed, a list of `AuditChange`. */
		changes: ctx.json,
		/** How the values before the write are known: `held`, `read` or `none`. */
		previous: ctx.enumOf(["held", "read", "none"]),
		/** No read gives it from then on; none when it is kept for good. */
		keptUntil: ctx.optionalOf(ctx.dateTime),
	})),
	{ name: "AuditEntry", expires: { at: "keptUntil" } },
) {}
markAppendOnly(AuditEntry);

const index = <const Keys extends readonly string[]>(...where: Keys) =>
	Object.freeze({
		where: Object.freeze(where),
		orderBy: "createdAt" as const,
	});

/**
 * The indexes of a log that is not kept apart by tenant, for a table that
 * declares its own:
 * `drizzleTableOf(AuditEntry, { dialect, indexes: AuditIndexes })`.
 *
 * @experimental
 */
export const AuditIndexes = Object.freeze({
	byRow: index("entity", "entityId"),
	byEntity: index("entity"),
	byPrincipal: index("principal"),
});

/** The indexes of a log with a `tenant`, as `AuditIndexes`. @experimental */
export const TenantAuditIndexes = Object.freeze({
	ofTenant: index("tenant"),
	ofTenantByRow: index("tenant", "entity", "entityId"),
	ofTenantByPrincipal: index("tenant", "principal"),
});

const reading = {
	entity: AuditEntry,
	actions: ["findById", "findMany", "findCursor", "count", "explain"],
	deletion: "hard",
} as const;

/** What `auditEntriesOf` takes. @experimental */
export interface AuditEntriesOptions<Tenant extends string = string> {
	/** Where the entries are; the provider of the application by default. */
	readonly provider?: IRepositoryProvider;
	/**
	 * The key of the context that holds the tenant of a call, the one the
	 * `scope` of the audited repositories names: a call then reads the entries
	 * of its tenant only.
	 */
	readonly tenant?: Tenant;
}

const unscoped = (provider: IRepositoryProvider | undefined) =>
	repositoryOf({
		...reading,
		indexes: AuditIndexes,
		...(provider === undefined ? {} : { provider }),
	});

const scoped = <Tenant extends string>(
	tenant: Tenant,
	provider: IRepositoryProvider | undefined,
) =>
	repositoryOf({
		...reading,
		indexes: TenantAuditIndexes,
		scope: { key: "tenant", context: tenant },
		...(provider === undefined ? {} : { provider }),
	});

/**
 * The repository of the audit log of an application, which registers it and
 * names it in `audit`:
 * `applicationOf({ entities: { AuditEntry }, repositories: { AuditEntries }, audit: { repository: AuditEntries } })`.
 * It only reads: the entries are added by the writes they tell of. Without
 * `provider`, it reads through the one of the application.
 *
 * @experimental
 */
export function auditEntriesOf(settings?: {
	readonly provider?: IRepositoryProvider;
	readonly tenant?: undefined;
}): ReturnType<typeof unscoped>;
export function auditEntriesOf<const Tenant extends string>(
	settings: AuditEntriesOptions<Tenant> & { readonly tenant: Tenant },
): ReturnType<typeof scoped<Tenant>>;
export function auditEntriesOf({ provider, tenant }: AuditEntriesOptions = {}) {
	return tenant === undefined ? unscoped(provider) : scoped(tenant, provider);
}
