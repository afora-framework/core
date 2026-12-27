import {
	blueprintOf,
	enumOf,
	optionalOf,
	recordOf,
	recordPluginOf,
} from "@afora/core";
import { limitsTeam } from "@afora/core/experimental";
import type { Subscription } from "../types";
import { type PlanAmount, plansOf } from "./declared";

/** What starts the scope of a flag of a plan. */
const PREFIX = "plan:";

/**
 * What `planned` adds: the plan of a tenant. A name that is not one of the
 * plans, or none, is the free one, so an old row never has more than it.
 */
export class PlannedRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The plan it pays; absent for the free one. */
		plan: ctx.optional.string,
	})),
) {
	/** The name of the plan it has now. */
	get currentPlan(): string {
		const { plans, free } = plansOf(this.constructor);
		return this.plan !== undefined && Object.hasOwn(plans, this.plan)
			? this.plan
			: free;
	}

	/** How many people it takes; a plan that does not say takes nobody more. */
	get planSeats(): number {
		const seats = this.declared.seats ?? 0;
		return seats === "unlimited" ? Number.MAX_SAFE_INTEGER : seats;
	}

	/** What its plan lets it do, by the names of the flags. */
	get planFlags(): readonly string[] {
		return this.declared.flags ?? [];
	}

	/** The limits of its plan, by name. */
	get planLimits(): Readonly<Record<string, PlanAmount>> {
		return this.declared.limits ?? {};
	}

	/** The limit `name` of its plan; `undefined`, which allows nothing, for one it does not declare. */
	planLimit(name: string): PlanAmount | undefined {
		const limits = this.planLimits;
		return Object.hasOwn(limits, name) ? limits[name] : undefined;
	}

	/** Gives it a plan; the free one with none. */
	moveTo(plan: string | undefined): this {
		return this.set("plan", plan);
	}

	private get declared() {
		return plansOf(this.constructor).plans[this.currentPlan] ?? {};
	}
}

/** The plan of a tenant, whose flags are scopes of every member. */
export const Planned = limitsTeam(
	recordPluginOf("planned", PlannedRecord, {
		description: "The plan of a tenant: its limits, and what it lets it do.",
	}),
	{
		scopes: {
			prefix: PREFIX,
			of: (tenant) => tenant.planFlags.map((flag) => `${PREFIX}${flag}`),
		},
	},
);

/** What `seated` adds: no key, only that the plan says how many people a team takes. */
export class SeatedRecord extends recordOf(blueprintOf(() => ({}))) {}

/** Tells a team that takes as many people as its plan has seats. */
export const Seated = limitsTeam(
	recordPluginOf("seated", SeatedRecord, {
		description: "The team takes as many people as its plan has seats.",
	}),
	{ seats: (tenant) => (tenant as unknown as PlannedRecord).planSeats },
);

/** Where a subscription is, as `Subscription` of the gateway says it. */
export const SubscriptionStatus = enumOf([
	"active",
	"past_due",
	"incomplete",
	"cancelled",
] as const);

/** Whether a subscription gives its plan: one whose renewal is late still does. */
export const isInForce = (status: string | undefined): boolean =>
	status === "active" || status === "past_due";

/** What `billable` adds: who pays, and the subscription as the gateway last told it. */
export class BillableRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The customer at the gateway. */
		customerId: ctx.optional.string,
		subscriptionId: ctx.optional.string,
		subscriptionStatus: optionalOf(SubscriptionStatus),
		/** When it renews, or ends when it is to be cancelled. */
		currentPeriodEnd: ctx.optional.dateTime,
		cancelAtPeriodEnd: ctx.optional.boolean,
		/** What someone has to look at: another subscription, or a price of no plan. */
		billingIssue: ctx.optional.string,
	})),
	{
		unique: ["subscriptionId"],
		sensitive: ["customerId", "subscriptionId", "billingIssue"],
	},
) {
	/** Whether it has a subscription that gives a plan. */
	get isSubscribed(): boolean {
		return isInForce(this.subscriptionStatus);
	}

	/** Keeps a subscription as the gateway tells it, and what is wrong with it. */
	follow(subscription: Subscription, issue?: string): this {
		return this.set("customerId", subscription.customer)
			.set("subscriptionId", subscription.id)
			.set("subscriptionStatus", subscription.status)
			.set("currentPeriodEnd", subscription.currentPeriodEnd?.toISOString())
			.set("cancelAtPeriodEnd", subscription.cancelAtPeriodEnd)
			.set("billingIssue", issue);
	}

	/** Says what is wrong; the subscription stays. */
	flagBilling(issue: string): this {
		return this.set("billingIssue", issue);
	}
}

/** The customer and the subscription of a tenant. */
export const Billable = recordPluginOf("billable", BillableRecord, {
	description: "The customer and the subscription of a tenant at the gateway.",
});

/** What `metered` adds: how much of a meter a tenant used in one period. */
export class MeteredRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The tenant, the meter and the period: one row for each. */
		slot: ctx.string,
		meter: ctx.string,
		/** When the period starts, in UTC. */
		periodStart: ctx.dateTime,
		used: ctx.integer({ min: 0 }),
	})),
	{ unique: ["slot"], change: ["used"] },
) {}

/** A count of a tenant in a period. */
export const Metered = recordPluginOf("metered", MeteredRecord, {
	description: "How much of a meter a tenant used in one period.",
});
