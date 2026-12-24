import { repositoryOf } from "../core/repository/repository";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { blueprintOf } from "./blueprint";
import { entityOf } from "./entity";

const DeliveryFields = blueprintOf((ctx) => ({
	/** What it is: an event to publish, an event for a subscription, or a job. */
	kind: ctx.enumOf(["publish", "subscription", "job"]),
	queue: ctx.string,
	/** The key of the publisher, or the name of the subscription or of the job. */
	target: ctx.string,
	/**
	 * `pending`: to run, or running. `held`: waits for the one before it.
	 * `done`: delivered. `dead`: given up on.
	 */
	status: ctx.enumOf(["pending", "held", "done", "dead"]),
	/**
	 * One date, by `status`: when it may run or, while it runs, when its
	 * lease ends (`pending`); when it can be removed (`done`); when it died
	 * (`dead`).
	 */
	dueAt: ctx.dateTime,
	/** How many times it was claimed. */
	attempts: ctx.integer,
	payload: ctx.json,
	/** Stores it once. */
	key: ctx.optionalOf(ctx.string),
	/** The next delivery of its chain. */
	next: ctx.optionalOf(ctx.id),
	/** Who runs it, while it runs, and after that until the next of its chain is let go. */
	claimedBy: ctx.optionalOf(ctx.string),
	/** The name and message of its last failure. */
	lastError: ctx.optionalOf(ctx.string),
}));

const settings = {
	name: "Delivery",
	versioned: true,
	unique: ["key"],
	change: ["status", "dueAt", "attempts", "claimedBy", "lastError"],
} as const;

/**
 * Something the application has to deliver, stored until it is: an event for
 * a publisher. The engine of `app.deliveries` moves it; your code reads it,
 * to list the dead ones for instance.
 */
export class Delivery extends entityOf(DeliveryFields, settings) {}

/**
 * `Delivery` with one more key, `trace`: the span that stored it, which the
 * span of each attempt then links to. A table made for `Delivery` needs the
 * column before, from a statement of your own (`app.migrate` does not add it);
 * until then, keep `Delivery`. Register it in the
 * place of `Delivery`, with the repository `tracedDeliveriesOf` makes:
 * `entities: { Delivery: TracedDelivery }`.
 */
export class TracedDelivery extends entityOf(
	DeliveryFields.join(
		blueprintOf((ctx) => ({
			/** The `id` of the span that stored it, when the application has a trace. */
			trace: ctx.optionalOf(ctx.string),
		})),
	),
	settings,
) {}

/**
 * The index of a repository of deliveries, for a table that declares its
 * own: `drizzleTableOf(Delivery, { dialect, indexes: DeliveryIndexes })`.
 */
export const DeliveryIndexes = Object.freeze({
	byDue: Object.freeze({
		where: Object.freeze(["queue", "status"] as const),
		orderBy: "dueAt" as const,
	}),
});

const repository = {
	actions: [
		"findById",
		"findByKey",
		"findMany",
		"count",
		"explain",
		"create",
		"update",
		"delete",
	],
	indexes: DeliveryIndexes,
	// A read outside the index fails instead of walking every delivery.
	scans: "reject",
	deletion: "hard",
} as const;

/**
 * The repository of the deliveries of an application, which registers it and
 * names it in `delivery`:
 * `applicationOf({ entities: { Delivery }, repositories: { Deliveries }, delivery: { repository: Deliveries } })`.
 * Without `provider`, it reads and writes through the one of the application.
 */
export function deliveriesOf(
	settings: { readonly provider?: IRepositoryProvider } = {},
) {
	return repositoryOf({
		entity: Delivery,
		...repository,
		...(settings.provider === undefined ? {} : { provider: settings.provider }),
	});
}

/** The repository of `TracedDelivery`, used as the one `deliveriesOf` makes. */
export function tracedDeliveriesOf(
	settings: { readonly provider?: IRepositoryProvider } = {},
) {
	return repositoryOf({
		entity: TracedDelivery,
		...repository,
		...(settings.provider === undefined ? {} : { provider: settings.provider }),
	});
}
