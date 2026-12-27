import { WRITE_ACTIONS } from "../audit/actions";
import { AUDIT_ENTRY_KEYS } from "../audit/audited";
import { markAuditedCommand } from "../audit/command";
import { previousNamesOf } from "../entity/abstract-entity";
import type { EntityDuration } from "../entity/types/entity.interface";
import { recordNameOf } from "../record/name";
import { typeOfKey } from "../repository/key-type";
import { isRepository } from "../repository/repository";
import {
	inspectRepository,
	providerOfRepository,
	type RepositoryInspection,
	setAuditedEntities,
	setRepositoryLog,
	stateOf,
} from "../repository/state";
import {
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
} from "./exceptions";
import type {
	AuditDescription,
	AuditSettings,
} from "./types/application.interface";

/** The `audit` of an application, checked: its own, or the one it inherited. */
export interface ApplicationAudit {
	/** The declaration of the repository, as `inspectRepository` identifies it. */
	readonly state: object;
	/** The name the repository is registered under. */
	readonly name: string;
	/** The application that declared it. */
	readonly from: string;
	readonly retention: EntityDuration | undefined;
	/** How long an entry is kept; for good without it. */
	readonly retentionMs: number | undefined;
}

/** A repository an application registers, by the declaration it was made from. */
interface Registered {
	readonly name: string;
	readonly key: object;
	readonly value: unknown;
}

/** The `audit` of each application (inherited or its own), for `extends`. */
const settingsOf = new WeakMap<object, ApplicationAudit>();

const DAY = 86_400_000;
const UNITS: Readonly<Record<string, number>> = {
	days: DAY,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};
/** 100 years: a date past the year 9999 cannot be stored. */
const MAX_RETENTION = 36_500 * DAY;

/** The milliseconds of `retention`; `undefined` when it cannot be used. */
function retentionOf(retention: unknown): number | undefined {
	if (typeof retention !== "object" || retention === null) return undefined;
	let total = 0;
	for (const [unit, amount] of Object.entries(retention)) {
		const size = Object.hasOwn(UNITS, unit) ? UNITS[unit] : undefined;
		if (size === undefined) return undefined;
		if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
			return undefined;
		}
		total += amount * size;
	}
	return total >= DAY && total <= MAX_RETENTION ? total : undefined;
}

const inspected = (repository: unknown) =>
	inspectRepository(repository) as RepositoryInspection;

/**
 * The `audit` of an application: its own setting, checked, else that of the
 * last extended application with one. `registered` are its repositories,
 * whose audited ones need it.
 */
export function auditOfApplication(
	source: string,
	declared: AuditSettings | undefined,
	extended: readonly object[],
	registered: readonly Registered[],
): ApplicationAudit | undefined {
	const invalid = (reason: string): never => {
		throw new InvalidApplicationDeclaration({ source, details: { reason } });
	};
	const audit = ownAuditOf(source, declared, extended, registered, invalid);
	const audited = registered.filter(
		({ value }) => inspected(value).audit === "writes",
	);
	const [first] = audited;
	if (audit === undefined) {
		return first === undefined
			? undefined
			: invalid(
					`repositories.${first.name} has audit: true: declare where its entries are kept with audit: { repository }, a repository of auditEntriesOf().`,
				);
	}
	const log = registered.find(({ key }) => key === audit.state) as Registered;
	const kept = inspected(log.value).scope;
	for (const { name, value } of audited) {
		const { entity, scope } = inspected(value);
		if (scope !== undefined && scope.context !== kept?.context) {
			invalid(
				`repositories.${name} is audited and has the scope { key: "${scope.key}", context: "${scope.context}" }, and the log in repositories.${log.name} does not keep tenants apart by it: declare the log with auditEntriesOf({ tenant: "${scope.context}" }).`,
			);
		}
		if (scope !== undefined && typeOfKey(entity, scope.key) === "number") {
			invalid(
				`repositories.${name} is audited and its scope key "${scope.key}" is a number: the log keeps tenants apart by a text, and could never be read with one. Hold the tenant in a text key.`,
			);
		}
		const beside = registered.find(
			(other) =>
				inspected(other.value).entity === entity &&
				inspected(other.value).audit !== "writes" &&
				inspected(other.value).actions.some((action) =>
					WRITE_ACTIONS.has(action),
				),
		);
		if (beside !== undefined) {
			invalid(
				`repositories.${name} has audit: true, and repositories.${beside.name} writes the same entity without it: give it audit: true too, or leave it the actions that read.`,
			);
		}
	}
	return audit;
}

function ownAuditOf(
	source: string,
	declared: AuditSettings | undefined,
	extended: readonly object[],
	registered: readonly Registered[],
	invalid: (reason: string) => never,
): ApplicationAudit | undefined {
	if (declared === undefined) {
		return extended
			.map((application) => settingsOf.get(application))
			.findLast((audit) => audit !== undefined);
	}
	if (
		typeof declared !== "object" ||
		declared === null ||
		!isRepository(declared.repository)
	) {
		return invalid(
			"Expected `audit` to be { repository }, the repository of auditEntriesOf().",
		);
	}
	const inspection = inspected(declared.repository);
	const entry = registered.find(({ key }) => key === inspection.state);
	if (entry === undefined) {
		throw new UnregisteredApplicationReference({
			source,
			details: { holder: "`audit`", reference: "its repository" },
		});
	}
	const { properties } = inspection.entity.blueprint;
	const missing = AUDIT_ENTRY_KEYS.filter(
		(key) => !Object.hasOwn(properties, key),
	);
	if (inspection.audit !== "log" || missing.length > 0) {
		invalid(
			"audit.repository cannot store the entries: its entity is not AuditEntry, nor extends it.",
		);
	}
	const { retention } = declared;
	const retentionMs =
		retention === undefined ? undefined : retentionOf(retention);
	if (retention !== undefined && retentionMs === undefined) {
		invalid(
			"Expected audit.retention to be a duration of at least one day, and 100 years at most, e.g. { days: 365 }.",
		);
	}
	return {
		state: inspection.state,
		name: entry.name,
		from: source,
		retention,
		retentionMs,
	};
}

/**
 * Refuses an `app.with` that replaces the repository of `audit`: an entry is
 * stored with the write it tells of, in the real one.
 */
export function checkAuditReplaced(
	source: string,
	audit: ApplicationAudit | undefined,
	replaced: ReadonlyMap<object, unknown> | undefined,
): void {
	if (audit === undefined || !replaced?.has(audit.state)) return;
	throw new InvalidApplicationDeclaration({
		source,
		details: {
			reason: `app.with cannot replace repositories.${audit.name}, the repository of \`audit\`: an entry is written with the change it tells of. Use testApplicationOf(app), which gives the application a store of its own.`,
		},
	});
}

/**
 * Gives each audited repository of `repositories`, as the application bound
 * them by name, the log its entries go to. Both must be on one provider: an
 * entry is stored with the write, or neither is.
 */
export function bindAudit(
	source: string,
	audit: ApplicationAudit | undefined,
	repositories: Readonly<Record<string, unknown>>,
): void {
	const declared = Object.values(repositories).map(
		(repository) => inspected(repository).entity,
	);
	// An entry told under a previous name is of the entity that has another now,
	// unless a new one took the name.
	const entities = new Map([
		...declared.flatMap((entity) =>
			previousNamesOf(entity).map((name) => [name, entity] as const),
		),
		...declared.map((entity) => [recordNameOf(entity), entity] as const),
	]);
	for (const repository of Object.values(repositories)) {
		if (inspected(repository).audit === "log") {
			setAuditedEntities(repository as object, entities);
		}
	}
	if (audit === undefined) return;
	const log = repositories[audit.name] as object;
	for (const [name, repository] of Object.entries(repositories)) {
		if (inspected(repository).audit !== "writes") continue;
		if (providerOfRepository(repository) !== providerOfRepository(log)) {
			throw new InvalidApplicationDeclaration({
				source,
				details: {
					reason: `repositories.${name} has audit: true, and is not on the provider of the log, repositories.${audit.name}: an entry is stored with the write it tells of, so both need the same one.`,
				},
			});
		}
		setRepositoryLog(repository as object, {
			state: stateOf(log),
			retentionMs: audit.retentionMs,
		});
	}
}

/** Lets the entries of what `command` writes name its operation, in an application with `audit`. */
export function auditCommand(
	command: object,
	audit: ApplicationAudit | undefined,
): void {
	if (audit !== undefined) markAuditedCommand(command);
}

/** Keeps the `audit` of `application` for those that extend it. */
export function setAudit(
	application: object,
	audit: ApplicationAudit | undefined,
): void {
	if (audit !== undefined) settingsOf.set(application, audit);
}

/** What `describe` gives of `audit`. */
export function auditDescriptionOf(audit: ApplicationAudit): AuditDescription {
	return {
		from: audit.from,
		repository: audit.name,
		...(audit.retention === undefined
			? {}
			: { retention: { ...audit.retention } }),
	};
}
