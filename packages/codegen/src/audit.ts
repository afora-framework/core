import type { ApplicationDescription } from "@afora/core/adapters";
import { canonicalDuration, durationProblem } from "./delivery";
import { fieldsOfDecl, rootOf } from "./graph";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope, usableProviderKeys } from "./scope";
import { isObject } from "./spec/field";
import type { AuditSpec, ResolvedSpec, SpecIssue } from "./spec/types";

/** The names the generated repository of the audit log and its entity are registered under. */
export const AUDIT_ENTRIES = "AuditEntries";
export const AUDIT_ENTRY = "AuditEntry";

/** The indexes of the log, as `AuditIndexes` and `TenantAuditIndexes` of `@afora/core/experimental`: a test compares them. */
const index = (...where: string[]) => ({ where, orderBy: "createdAt" });
export const AUDIT_INDEXES = {
	byRow: index("entity", "entityId"),
	byEntity: index("entity"),
	byPrincipal: index("principal"),
};
export const TENANT_AUDIT_INDEXES = {
	ofTenant: index("tenant"),
	ofTenantByRow: index("tenant", "entity", "entityId"),
	ofTenantByPrincipal: index("tenant", "principal"),
};

const KEYS = ["provider", "retention", "tenant"];
const MAX_DAYS = 36_500;
const DAY = 86_400;
const UNITS: Readonly<Record<string, number>> = {
	days: DAY,
	hours: 3600,
	minutes: 60,
	seconds: 1,
};

/** The actions of a repository that write. */
const WRITES = [
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
];

/** What `auditOf` and `auditLog` read: the entity as the core declares it. */
const ENTRY = {
	fields: {
		entity: "string",
		entityId: "string",
		action: { enum: ["create", "update", "delete", "restore"] },
		operation: "string?",
		useCase: "string?",
		actor: { enum: ["caller", "anonymous", "system"] },
		principal: "string?",
		scopes: "string[]",
		name: "string?",
		tenant: "string",
		changes: "json",
		previous: { enum: ["held", "read", "none"] },
		keptUntil: "dateTime?",
	},
};

type Json = Readonly<Record<string, unknown>>;

/** The key of the context of `audit.tenant`, when it is one. */
const tenantOf = (audit: unknown): string | undefined =>
	isObject(audit) && typeof audit.tenant === "string"
		? audit.tenant
		: undefined;

/** What `audit` declares without a declaration of the spec: the log and its entity. */
export function auditDeclarations(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): Decl[] {
	const own = spec.audit !== undefined;
	const [via, inherited] =
		[...extended].findLast(([, { spec }]) => spec?.audit !== undefined) ?? [];
	if (!own && inherited === undefined) return [];
	const tenant = tenantOf(own ? spec.audit : inherited?.spec?.audit);
	const origin = '"audit"';
	return [
		{
			kind: "entity",
			name: AUDIT_ENTRY,
			spec: ENTRY,
			origin,
			via: AUDIT_ENTRY,
			builtIn: "core",
		},
		{
			kind: "repository",
			name: AUDIT_ENTRIES,
			spec: {
				entity: AUDIT_ENTRY,
				actions: ["findById", "findMany", "findCursor", "count", "explain"],
				...(tenant === undefined
					? {}
					: { scope: { key: "tenant", context: tenant } }),
			},
			origin,
			...(own
				? { via: AUDIT_ENTRIES, builtIn: "generated" as const }
				: { via }),
		},
	];
}

/** The labels of the extended specs that declare `audit`, at any depth, each once. */
function inheritedFrom(scope: Scope): string[] {
	const found = new Map<ResolvedSpec, string>();
	const seen = new Set<ResolvedSpec>();
	const visit = (resolved: ResolvedSpec, ref: string): void => {
		if (seen.has(resolved)) return;
		seen.add(resolved);
		for (const [child, spec] of Object.entries(resolved.extends ?? {})) {
			visit(spec, child);
		}
		if (resolved.spec?.audit !== undefined) {
			found.set(resolved, resolved.spec.name ?? ref);
		}
	};
	for (const [ref, resolved] of scope.extended) visit(resolved, ref);
	return [...found.values()];
}

/** Why `retention` is not a duration from one day to 100 years, or `undefined`. */
function retentionProblem(retention: unknown): string | undefined {
	const problem = durationProblem(retention, '{ "days": 365 }');
	if (problem !== undefined) return problem;
	const seconds = Object.entries(retention as Record<string, number>).reduce(
		(sum, [unit, amount]) => sum + amount * (UNITS[unit] ?? 0),
		0,
	);
	if (seconds < DAY) {
		return 'An entry is kept for one day at least: { "days": 1 }.';
	}
	return seconds > MAX_DAYS * DAY
		? `An entry is kept for 100 years at most: { "days": ${MAX_DAYS} }.`
		: undefined;
}

function checkSetting(audit: unknown, scope: Scope, issues: SpecIssue[]): void {
	if (!isObject(audit)) {
		issues.push(
			issue(
				["audit"],
				"invalid_audit",
				'"audit" is { "provider"?: "<key of providers>", "retention"?: { "days": 365 }, "tenant"?: "<context key>" }.',
			),
		);
		return;
	}
	for (const key of Object.keys(audit)) {
		if (KEYS.includes(key)) continue;
		issues.push(
			issue(
				["audit", key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: ${KEYS.join(", ")}.`,
				{ name: key, among: KEYS },
			),
		);
	}
	const { provider, retention, tenant } = audit;
	const keys = usableProviderKeys(scope);
	if (provider !== undefined && !keys.includes(provider as string)) {
		issues.push(
			issue(
				["audit", "provider"],
				"unknown_provider",
				`"audit" names a key of "providers"${keys.length > 0 ? ` (${keys.join(", ")})` : ""}; without "provider" it uses that of the application.`,
				{ name: provider, among: keys },
			),
		);
	}
	const problem =
		retention === undefined ? undefined : retentionProblem(retention);
	if (problem !== undefined) {
		issues.push(issue(["audit", "retention"], "invalid_audit", problem));
	}
	if (
		tenant !== undefined &&
		(typeof tenant !== "string" || !/^[A-Za-z_]\w*$/.test(tenant))
	) {
		issues.push(
			issue(
				["audit", "tenant"],
				"invalid_audit",
				'"tenant" is the key of the context that holds the tenant of a call, as the "scope" of the audited repositories names it.',
			),
		);
	}
}

/** The provider a repository or the log uses, to compare: a key, the default, or one of its own. */
const providerOf = (given: unknown, input: Json): string => {
	const provider = given ?? input.provider;
	return typeof provider === "string"
		? `"${provider}"`
		: given === undefined
			? "the provider of the application"
			: "a provider of its own";
};

/** Whether the key `name` of `entity` holds a number, as far as the spec says. */
function holdsNumber(
	entity: Decl | undefined,
	name: string,
	scope: Scope,
): boolean {
	const field = entity && fieldsOfDecl(entity)?.[name];
	if (field === undefined) return false;
	if (field.kind === "money" || field.kind === "sequence") return true;
	if (field.kind !== "type") return false;
	const root = rootOf(field.type, scope);
	return (
		root?.kind === "std" && ["number", "integer"].includes(root.info.schemaType)
	);
}

/** Checks a repository the spec declares over the entries: they are read, and nothing else. */
function checkLogRepository({ name, spec }: Decl, issues: SpecIssue[]): void {
	const invalid = (key: string, message: string): void => {
		issues.push(issue(["repositories", name, key], "invalid_audit", message));
	};
	const write = Array.isArray(spec.actions)
		? spec.actions.find((action) => WRITES.includes(String(action)))
		: undefined;
	if (write !== undefined) {
		invalid(
			"actions",
			`"${String(write)}" is not an action of ${AUDIT_ENTRY}: the audit log is only added to, by the writes it tells of.`,
		);
	}
	if (spec.audit === true) {
		invalid("audit", `${AUDIT_ENTRY} is the audit log, which is not audited.`);
	}
	if (isObject(spec.parents) && Object.keys(spec.parents).length > 0) {
		invalid(
			"parents",
			`${AUDIT_ENTRY} is the audit log: a delete of a parent cannot remove its entries.`,
		);
	}
}

/**
 * Checks the top-level `audit`, which generates the repository
 * `AuditEntries`, and the repositories with `"audit": true`, which need it on
 * their provider and with their tenants. What an extended spec gives is
 * checked when the application is declared.
 */
export function checkAudit(
	input: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { audit } = input;
	const inherited = inheritedFrom(scope);
	if (audit !== undefined) checkSetting(audit, scope, issues);
	if (inherited.length + (audit === undefined ? 0 : 1) > 1) {
		issues.push(
			issue(
				audit === undefined ? ["extends"] : ["audit"],
				"audit_conflict",
				`An application has one "audit", and ${inherited.map((name) => `"${name}"`).join(", ")} ${inherited.length > 1 ? "declare" : "declares"} it already: keep one.`,
			),
		);
	}
	const hasLog = audit !== undefined || inherited.length > 0;
	if (hasLog) {
		for (const name of [AUDIT_ENTRIES, AUDIT_ENTRY]) {
			const decl = scope.decls.get(name);
			if (decl === undefined || decl.origin === '"audit"') continue;
			issues.push(
				issue(
					["audit"],
					"name_collision",
					`"audit" generates ${AUDIT_ENTRIES} and registers the entity ${AUDIT_ENTRY}: rename the ${decl.kind} "${name}".`,
				),
			);
		}
	}
	const repositories = [...scope.decls.values()].filter(
		({ kind, via }) => kind === "repository" && via === undefined,
	);
	for (const repository of repositories) {
		if (hasLog && repository.spec.entity === AUDIT_ENTRY) {
			checkLogRepository(repository, issues);
			if (repository.spec.audit === true) continue;
		}
		if (repository.spec.audit === undefined) continue;
		const invalid = (message: string, code = "invalid_audit"): void => {
			issues.push(
				issue(["repositories", repository.name, "audit"], code, message),
			);
		};
		if (typeof repository.spec.audit !== "boolean") {
			invalid('"audit" must be true or false.');
			continue;
		}
		if (!repository.spec.audit) continue;
		if (!hasLog) {
			invalid(
				`"${repository.name}" is audited: declare where its entries are kept at the top level, "audit": {} (the provider of the application) or "audit": { "provider": "<key of providers>" }.`,
				"missing_audit",
			);
			continue;
		}
		if (isObject(audit)) {
			const stored = providerOf(audit.provider, input);
			const used = providerOf(repository.spec.provider, input);
			if (stored !== used || used === "a provider of its own") {
				invalid(
					`An entry is stored with the write it tells of, so both need one provider: "audit" uses ${stored}, and "${repository.name}" ${used}.`,
				);
			}
			const kept = scopeOfRepository(repository);
			const context = kept?.context;
			if (
				kept !== undefined &&
				holdsNumber(
					scope.decls.get(String(repository.spec.entity)),
					kept.key,
					scope,
				)
			) {
				invalid(
					`"${kept.key}", the scope key of "${repository.name}", holds a number: the log keeps tenants apart by a text, and could never be read with one. Hold the tenant in a text key.`,
				);
			}
			if (context !== undefined && context !== audit.tenant) {
				invalid(
					`"${repository.name}" keeps the rows of each "${context}" apart, and so must the log: "audit": { "tenant": "${context}" }.`,
				);
			}
		}
		const beside = repositories.find(
			({ spec }) =>
				spec.audit !== true &&
				spec.entity === repository.spec.entity &&
				Array.isArray(spec.actions) &&
				spec.actions.some((action) => WRITES.includes(String(action))),
		);
		if (beside !== undefined) {
			invalid(
				`"${beside.name}" writes the same entity without "audit": true: give it too, or leave it the actions that read.`,
			);
		}
	}
}

/** Checks `auditOf` and `auditLog`, and any other standard use case over the log: who may read it. */
export function checkAuditUseCase(
	spec: Json,
	repository: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
	refuseAccess: (message: string) => void,
): void {
	const { generic, access } = spec;
	const readsLog = generic === "auditOf" || generic === "auditLog";
	const isLog = repository?.spec.entity === AUDIT_ENTRY;
	if (readsLog && repository !== undefined && !isLog) {
		invalid(
			undefined,
			`"${generic}" reads the audit log: its repository is "${AUDIT_ENTRIES}", which "audit" generates, or another of the entity ${AUDIT_ENTRY}.`,
		);
	}
	if ((readsLog || isLog) && (!isObject(access) || access.public === true)) {
		refuseAccess(
			`"${generic}" needs "access", and not a public one: whoever calls it reads the values of the entities the log tells of. E.g. { "scopes": ["audit:read"] }.`,
		);
	}
	if (!readsLog) return;
	for (const key of ["idempotent", "live", "errors"]) {
		const { options } = spec;
		if (key === "errors" ? isObject(options) && key in options : key in spec) {
			invalid(
				key === "errors" ? key : undefined,
				`"${generic}" has no "${key}": it only reads the log.`,
			);
		}
	}
	if (generic !== "auditOf") return;
	const name = isObject(spec.options) ? spec.options.entity : undefined;
	const entity = typeof name === "string" ? scope.decls.get(name) : undefined;
	if (
		entity?.kind !== "entity" ||
		entity.name === AUDIT_ENTRY ||
		fieldsOfDecl(entity) === undefined
	) {
		invalid(
			"entity",
			'"auditOf" needs "entity": the name of the entity whose history it gives.',
		);
	}
}

/** `audit` in its canonical form: the units of `retention` in order. */
export function canonicalAudit(value: unknown): AuditSpec | undefined {
	if (!isObject(value)) return undefined;
	const { provider, retention, tenant } = value;
	return {
		...(provider === undefined ? {} : { provider: provider as string }),
		...(isObject(retention)
			? { retention: canonicalDuration(retention) as AuditSpec["retention"] }
			: {}),
		...(tenant === undefined ? {} : { tenant: tenant as string }),
	};
}

/** The `audit` an application declares itself; an inherited one comes back with `extends`. */
export function ownAuditOf(
	description: ApplicationDescription,
): ApplicationDescription["audit"] {
	return description.audit?.from === description.name
		? description.audit
		: undefined;
}

/** The `audit` as the spec says it, or why it cannot: its repository is the one it generates. */
export function auditSpecOf(
	description: ApplicationDescription,
	{ repository, retention }: NonNullable<ApplicationDescription["audit"]>,
): AuditSpec | string {
	const described = description.repositories[repository];
	const provider = described?.provider;
	if (provider !== undefined && provider.kind !== "ref") {
		return `The repository "${repository}" of audit declares a provider of its own, which "audit" cannot name. Declare it in providersOf, or leave it out to use the provider of the application.`;
	}
	if (repository !== AUDIT_ENTRIES) {
		return `The repository of audit is registered as "${repository}", and "audit" generates ${AUDIT_ENTRIES}: register it by that name.`;
	}
	const tenant = described?.scope?.context;
	return {
		...(provider === undefined
			? {}
			: { provider: (provider as { readonly key: string }).key }),
		...(retention === undefined ? {} : { retention: { ...retention } }),
		...(tenant === undefined ? {} : { tenant }),
	};
}
