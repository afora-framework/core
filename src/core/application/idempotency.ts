import { InvalidCommandDeclaration } from "../command/exceptions";
import {
	bindIdempotency,
	type IdempotencyRepository,
} from "../command/idempotency";
import type { AnyCommand } from "../command/types/command.interface";
import { isVersionedEntityClass } from "../entity/abstract-entity";
import type { EntityDuration } from "../entity/types/entity.interface";
import { isRepository } from "../repository/repository";
import {
	inspectRepository,
	type RepositoryInspection,
} from "../repository/state";
import { idempotentDeclarationOf } from "../use-case/idempotent-input";
import type { AnyUseCaseClass } from "../use-case/use-case";
import {
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
} from "./exceptions";
import type {
	IdempotencyDescription,
	IdempotencySettings,
} from "./types/application.interface";

/**
 * Key of the `idempotency` settings that gives what waits for the call that
 * holds a key, in place of a timer: for the tests of afora. @internal
 */
export const IdempotencyWaitKey: unique symbol = Symbol(
	"afora.idempotency.wait",
);
type Wait = (ms: number) => Promise<void>;

/** The `idempotency` of an application, checked: its own, or the one it inherited. */
export interface ApplicationIdempotency {
	/** The declaration of the repository, as `inspectRepository` identifies it. */
	readonly state: object;
	/** The name the repository is registered under. */
	readonly name: string;
	/** The application that declared it. */
	readonly from: string;
	readonly retention: EntityDuration | undefined;
	readonly retentionMs: number;
	readonly wait: Wait | undefined;
}

/** The `idempotency` of each application (inherited or its own), for `extends`. */
const settingsOf = new WeakMap<object, ApplicationIdempotency>();

const ACTIONS = ["findMany", "create", "update"];
const FIELDS = [
	"operation",
	"fingerprint",
	"status",
	"claimedBy",
	"leaseUntil",
	"keptUntil",
	"httpStatus",
	"answer",
];
const UNITS: Readonly<Record<string, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};
const DAY = 86_400_000;
const MINUTE = 60_000;
/** 100 years: a date past the year 9999 cannot be stored. */
const MAX_RETENTION = 36_500 * DAY;

/** The milliseconds of `retention`; a day without one, `undefined` when it cannot be used. */
function retentionOf(retention: unknown): number | undefined {
	if (retention === undefined) return DAY;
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
	return total >= MINUTE && total <= MAX_RETENTION ? total : undefined;
}

/** Why the repository cannot store the keys, or `undefined`. */
function repositoryProblem(
	inspection: RepositoryInspection,
): string | undefined {
	const entity = inspection.entity as unknown as {
		readonly blueprint: { readonly properties: object };
	};
	if (!isVersionedEntityClass(entity)) return "its entity is not versioned";
	const missing = FIELDS.filter(
		(key) => !Object.hasOwn(entity.blueprint.properties, key),
	);
	if (missing.length > 0) return `its entity has no ${missing.join(", ")}`;
	const actions = ACTIONS.filter((key) => !inspection.actions.includes(key));
	if (actions.length > 0) return `it has no ${actions.join(", ")}`;
	// The tenant is part of the key itself.
	if (inspection.scope !== undefined) return "it has a scope";
	return undefined;
}

/**
 * The `idempotency` of an application: its own setting, checked, else that of
 * the last extended application with one. `registered` are its repositories.
 */
export function idempotencyOf(
	source: string,
	declared: IdempotencySettings | undefined,
	extended: readonly object[],
	registered: Iterable<{ readonly name: string; readonly key: object }>,
): ApplicationIdempotency | undefined {
	if (declared === undefined) {
		return extended
			.map((application) => settingsOf.get(application))
			.findLast((idempotency) => idempotency !== undefined);
	}
	const invalid = (reason: string): never => {
		throw new InvalidApplicationDeclaration({ source, details: { reason } });
	};
	if (
		typeof declared !== "object" ||
		declared === null ||
		!isRepository(declared.repository)
	) {
		return invalid(
			"Expected `idempotency` to be { repository }, the repository of idempotencyKeysOf().",
		);
	}
	const inspection = inspectRepository(
		declared.repository,
	) as RepositoryInspection;
	const entry = [...registered].find(({ key }) => key === inspection.state);
	if (entry === undefined) {
		throw new UnregisteredApplicationReference({
			source,
			details: { holder: "`idempotency`", reference: "its repository" },
		});
	}
	const problem = repositoryProblem(inspection);
	if (problem !== undefined) {
		invalid(`idempotency.repository cannot store the keys: ${problem}.`);
	}
	const retentionMs = retentionOf(declared.retention);
	if (retentionMs === undefined) {
		return invalid(
			"Expected idempotency.retention to be a duration of at least one minute, and 100 years at most, e.g. { hours: 24 }.",
		);
	}
	return {
		state: inspection.state,
		name: entry.name,
		from: source,
		retention: declared.retention,
		retentionMs,
		wait: (declared as { readonly [IdempotencyWaitKey]?: Wait })[
			IdempotencyWaitKey
		],
	};
}

/**
 * Refuses an `app.with` that replaces the repository of `idempotency`: an
 * answer is stored in the transaction of a command, in the real one.
 */
export function checkIdempotencyReplaced(
	source: string,
	idempotency: ApplicationIdempotency | undefined,
	replaced: ReadonlyMap<object, unknown> | undefined,
): void {
	if (idempotency === undefined || !replaced?.has(idempotency.state)) return;
	throw new InvalidApplicationDeclaration({
		source,
		details: {
			reason: `app.with cannot replace repositories.${idempotency.name}, the repository of \`idempotency\`: an answer is written in the transaction of a command. Use testApplicationOf(app), which gives the application a store of its own.`,
		},
	});
}

/** Keeps the `idempotency` of `application` for those that extend it. */
export function setIdempotency(
	application: object,
	idempotency: ApplicationIdempotency | undefined,
): void {
	if (idempotency !== undefined) settingsOf.set(application, idempotency);
}

/** What `describe` gives of `idempotency`. */
export function idempotencyDescriptionOf(
	idempotency: ApplicationIdempotency,
): IdempotencyDescription {
	return {
		from: idempotency.from,
		repository: idempotency.name,
		...(idempotency.retention === undefined
			? {}
			: { retention: { ...idempotency.retention } }),
	};
}

/**
 * Gives `command` where the answers of its `idempotent` operations are kept,
 * when it has any; before `verifyCommand`, which checks that a transaction
 * covers them. Without `idempotency`, the application is refused. `bound` is
 * its repository, as the application named `application` bound it.
 */
export function bindIdempotentOperations(
	command: AnyCommand,
	idempotency: ApplicationIdempotency | undefined,
	bound: object | undefined,
	application: string,
): void {
	const idempotent = Object.entries(
		command.useCases as Readonly<Record<string, AnyUseCaseClass>>,
	).filter(([, UseCase]) => UseCase.idempotent);
	const [first] = idempotent;
	if (first === undefined) return;
	const refused = (reason: string) =>
		new InvalidCommandDeclaration({
			source: command.commandName,
			details: { reason },
		});
	if (idempotency === undefined || bound === undefined) {
		throw refused(
			`${command.commandName}.${first[0]} is idempotent: declare where its answers are kept with applicationOf({ idempotency: { repository } }).`,
		);
	}
	// The use case was checked alone: a command may have a wider context, and a
	// decorator may have given the route after.
	for (const [operation, UseCase] of idempotent) {
		const declared = idempotentDeclarationOf(true, {
			blueprint: UseCase.blueprint,
			context: command.context ?? UseCase.context,
			route: UseCase.route,
		});
		if (typeof declared === "string") {
			throw refused(`${command.commandName}.${operation}: ${declared}`);
		}
	}
	bindIdempotency(command, {
		repository: bound as IdempotencyRepository,
		application,
		retentionMs: idempotency.retentionMs,
		wait: idempotency.wait,
	});
}
