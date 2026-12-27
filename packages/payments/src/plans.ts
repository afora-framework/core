/**
 * `@afora/payments/plans`: plans, seats and meters of a tenant as formulas.
 * `planned` says what each plan allows, `seated` how many people a team
 * takes, `billable` keeps the subscription the gateway says, and `metered`
 * counts what is used in a period. Experimental.
 */
import { listOf, StringProperty } from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import {
	BILLING_KEYS,
	billingEvent,
	changePlan,
	manageBilling,
	subscribe,
} from "./plans/billing";
import { MetersProperty, PlansProperty } from "./plans/declared";
import { meterUse, usageGet } from "./plans/meters";
import { Billable, Metered, Planned, Seated } from "./plans/records";

export type { Period, PlanAmount, Plans } from "./plans/declared";
export {
	Billable,
	BillableRecord,
	Metered,
	MeteredRecord,
	Planned,
	PlannedRecord,
	Seated,
	SeatedRecord,
	SubscriptionStatus,
} from "./plans/records";
export {
	billingEvent,
	changePlan,
	manageBilling,
	meterUse,
	subscribe,
	usageGet,
};

const post = <const Path extends string>(path: Path) =>
	({ method: "post", path }) as const;

/** The plans of a tenant, as data. */
export const planned = formulaOf("planned", {
	version: "1.0.0",
	description:
		"The plan of a tenant: its seats, its limits, and what it lets its members do, as the scopes plan:<flag>.",
	options: {
		plans: { type: "value", field: PlansProperty },
		free: { type: "value", field: StringProperty, optional: true },
	},
	plugins: [Planned],
	// An input could choose the plan.
	keeps: ["create"],
	operations: { create: { omit: ["plan"] } },
} as const);

/** A team of as many people as its plan has seats. */
export const seated = formulaOf("seated", {
	version: "1.0.0",
	description:
		"A team takes as many people as its plan has seats, open invitations included; past them, inviting and joining are a 409.",
	requires: { plugins: ["planned"] },
	plugins: [Seated],
});

/** The subscription of a tenant, as the gateway says it. */
export const billable = formulaOf("billable", {
	version: "1.0.0",
	description:
		"The subscription of a tenant, kept as the gateway says it: subscribing, changing the plan, and the page of its bills.",
	options: {
		returnUrl: { type: "value", field: StringProperty },
		cancelUrl: { type: "value", field: StringProperty, optional: true },
		webhook: {
			type: "value",
			field: listOf(StringProperty, { minItems: 1 }),
			optional: true,
		},
	},
	requires: { plugins: ["planned"] },
	plugins: [Billable],
	sensitive: {
		customerId: "Opens the billing of its own tenant; no answer shows it.",
		subscriptionId: "Finds the tenant of an event; no answer shows it.",
		billingIssue:
			"Says what to look at, with ids of the gateway; no answer shows it.",
	},
	// create: an input could name the customer of another. billingEvent: a plan
	// nobody pays any more would stay.
	keeps: ["create", "billingEvent"],
	useCases: {
		subscribe: {
			plugin: subscribe,
			options: {
				returnUrl: formulaOption("returnUrl"),
				cancelUrl: formulaOption("cancelUrl"),
			},
			route: post("/billing/subscribe"),
		},
		changePlan: { plugin: changePlan, route: post("/billing/plan") },
		manageBilling: {
			plugin: manageBilling,
			options: { returnUrl: formulaOption("returnUrl") },
			route: post("/billing/portal"),
		},
		billingEvent: {
			plugin: billingEvent,
			options: { webhook: formulaOption("webhook") },
			route: post("/billing/webhook"),
		},
	},
	operations: { create: { omit: BILLING_KEYS } },
} as const);

/** What a tenant used in a period, against the limits of its plan. */
export const metered = formulaOf("metered", {
	version: "1.0.0",
	description:
		"Counts what a tenant uses in each hour, day or month, and refuses what is past the limit of its plan with a 429 until the next one.",
	options: { meters: { type: "value", field: MetersProperty } },
	requires: { keys: { tenant: "entity" }, tenant: true },
	plugins: [Metered],
	// A count made by an input could be any number.
	keeps: ["create"],
	useCases: {
		usageGet: { plugin: usageGet, route: { method: "get", path: "" } },
		meterUse: { plugin: meterUse, route: post("/use") },
	},
	operations: {
		create: { omit: ["slot", "meter", "periodStart", "used"] },
	},
} as const);

/**
 * The formulas of plans, the export the package.json names: in an
 * `afora.json`, `"formulas": [{ "use": "planned", "plans": { ... } }]`.
 */
export const PlanFormulas = formulaCatalogOf(
	planned,
	seated,
	billable,
	metered,
);

/** The same formulas as data, for the `--formulas` flag of codegen. */
export const formulas = formulaEntriesOf(PlanFormulas, {
	module: "@afora/payments/plans",
	export: "PlanFormulas",
});
