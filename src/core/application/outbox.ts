import { InvalidCommandDeclaration } from "../command/exceptions";
import type { AnyCommand } from "../command/types/command.interface";
import { bindDeliveries } from "../delivery/bound";
import { millisecondsOf } from "../delivery/duration";
import type { DeliveryRepository } from "../delivery/types/engine.interface";
import { isVersionedEntityClass } from "../entity/abstract-entity";
import type { EntityDuration } from "../entity/types/entity.interface";
import { eventPolicyTransactionOf } from "../event-policy/event-policy";
import { isRepository } from "../repository/repository";
import {
	inspectRepository,
	type RepositoryInspection,
} from "../repository/state";
import {
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
} from "./exceptions";
import { enqueuesJobs } from "./jobs";
import type {
	DeliveryDescription,
	DeliverySettings,
} from "./types/application.interface";

/** The `delivery` of an application, checked: its own, or the one it inherited. */
export interface ApplicationDelivery {
	/** The declaration of the repository, as `inspectRepository` identifies it. */
	readonly state: object;
	/** The name the repository is registered under. */
	readonly name: string;
	/** The application that declared it. */
	readonly from: string;
	readonly retention: EntityDuration | undefined;
	/** How long a delivery that is done is kept, in milliseconds. */
	readonly retentionMs: number;
}

/** The `delivery` of each application (inherited or its own), for `extends`. */
const deliverySettings = new WeakMap<object, ApplicationDelivery>();

const ACTIONS = [
	"findById",
	"findByKey",
	"findMany",
	"create",
	"update",
	"delete",
];
const FIELDS = [
	"kind",
	"queue",
	"target",
	"status",
	"dueAt",
	"attempts",
	"payload",
	"key",
	"next",
];
const DAY = 86_400_000;
/** The longest retention, 100 years: a date past the year 9999 cannot be stored. */
const MAX_RETENTION = 36_500 * DAY;

/** The milliseconds of `retention`; 7 days without one, `undefined` when it cannot be used. */
function retentionOf(retention: unknown): number | undefined {
	if (retention === undefined) return 7 * DAY;
	const total = millisecondsOf(retention);
	return total !== undefined && total >= DAY && total <= MAX_RETENTION
		? total
		: undefined;
}

/** Why the repository cannot store deliveries, or `undefined`. */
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
	// The engine runs the deliveries of every tenant, outside a call.
	if (inspection.scope !== undefined) return "it has a scope";
	const { byDue } = inspection.indexes;
	if (
		byDue === undefined ||
		byDue.orderBy !== "dueAt" ||
		[byDue.where ?? []].flat().join() !== "queue,status"
	) {
		return 'it has no index byDue: { where: ["queue", "status"], orderBy: "dueAt" }';
	}
	return undefined;
}

/**
 * The `delivery` of an application: its own setting, checked, else that of
 * the last extended application with one. `registered` are its repositories.
 */
export function deliveryOf(
	source: string,
	declared: DeliverySettings | undefined,
	extended: readonly object[],
	registered: Iterable<{ readonly name: string; readonly key: object }>,
): ApplicationDelivery | undefined {
	if (declared === undefined) {
		return extended
			.map((application) => deliverySettings.get(application))
			.findLast((delivery) => delivery !== undefined);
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
			"Expected `delivery` to be { repository }, a repository of deliveries.",
		);
	}
	// Dropping it in silence would change how many run at once.
	if ((declared as { queues?: unknown }).queues !== undefined) {
		invalid("delivery.queues was removed: declare the queue in `queues`.");
	}
	const inspection = inspectRepository(
		declared.repository,
	) as RepositoryInspection;
	const entry = [...registered].find(({ key }) => key === inspection.state);
	if (entry === undefined) {
		throw new UnregisteredApplicationReference({
			source,
			details: { holder: "`delivery`", reference: "its repository" },
		});
	}
	const problem = repositoryProblem(inspection);
	if (problem !== undefined) {
		invalid(`delivery.repository cannot store deliveries: ${problem}.`);
	}
	const retentionMs = retentionOf(declared.retention);
	if (retentionMs === undefined) {
		return invalid(
			"Expected delivery.retention to be a duration of at least one day, and 100 years at most, e.g. { days: 7 }.",
		);
	}
	return {
		state: inspection.state,
		name: entry.name,
		from: source,
		retention: declared.retention,
		retentionMs,
	};
}

/**
 * Refuses an `app.with` that replaces the repository of `delivery`: what is
 * stored in a transaction, and what `app.deliveries` runs, would still use
 * the real one.
 */
export function checkDeliveryReplaced(
	source: string,
	delivery: ApplicationDelivery | undefined,
	replaced: ReadonlyMap<object, unknown> | undefined,
): void {
	if (delivery === undefined || !replaced?.has(delivery.state)) return;
	throw new InvalidApplicationDeclaration({
		source,
		details: {
			reason: `app.with cannot replace repositories.${delivery.name}, the repository of \`delivery\`: its rows are written in the transaction of a command. Use testApplicationOf(app), which gives the application a store of its own.`,
		},
	});
}

/** Keeps the `delivery` of `application` for those that extend it. */
export function setDelivery(
	application: object,
	delivery: ApplicationDelivery | undefined,
): void {
	if (delivery !== undefined) deliverySettings.set(application, delivery);
}

/** What `describe` gives of `delivery`. */
export function deliveryDescriptionOf(
	delivery: ApplicationDelivery,
): DeliveryDescription {
	return {
		from: delivery.from,
		repository: delivery.name,
		...(delivery.retention === undefined
			? {}
			: { retention: { ...delivery.retention } }),
	};
}

/**
 * Gives `command` the repository its event policy stores deliveries in, or
 * its use cases store jobs in, when it stores any; before `verifyCommand`: in
 * a transaction, both need one provider. Without one, the application is refused. `bound` is the repository of `delivery`, as the application bound it.
 */
export function bindOutbox(command: AnyCommand, bound: object | undefined) {
	if (eventPolicyTransactionOf(command.events) === undefined) {
		if (bound !== undefined && command.transaction && enqueuesJobs(command)) {
			bindDeliveries(command, bound as DeliveryRepository);
		}
		return;
	}
	if (bound === undefined) {
		throw new InvalidCommandDeclaration({
			source: command.commandName,
			details: {
				reason: `The event policy ${(command.events as { readonly name: string }).name} stores deliveries: declare where with applicationOf({ delivery: { repository } }).`,
			},
		});
	}
	bindDeliveries(command, bound as DeliveryRepository);
}
