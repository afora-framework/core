import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	optionalOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
} from "@afora/core";
import { PlanFormulas } from "../src/plans";

// #665: an import takes as columns what the create of a resource takes: no
// key that a formula of the plans leaves out of it.

const { planned, seated, billable, metered } = PlanFormulas.context;

// The entities and their use cases are read as data.
type Loose = ReturnType<typeof JSON.parse>;

class Workspace extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{
		name: "Workspace",
		versioned: true,
		change: ["name"],
		formulas: [
			planned({ plans: { free: { seats: 2 }, pro: { price: "price_pro", seats: 4 } } } as never),
			seated,
			billable({
				returnUrl: "https://app.test/billing",
				cancelUrl: "https://app.test/plans",
			}),
		],
	},
) {}

class Usage extends entityOf(
	blueprintOf((ctx) => ({
		workspaceId: ctx.string,
		tenant: optionalOf(Workspace),
	})),
	{
		name: "Usage",
		formulas: [metered({ meters: { exports: "month" } } as never)],
	},
) {}

const open = { public: true };
const Workspaces = repositoryOf({
	entity: Workspace,
	actions: ["findById", "findBySubscriptionId", "create", "update"],
});
const Usages = repositoryOf({
	entity: Usage,
	relations: [Workspaces],
	scope: { key: "workspaceId", context: "workspaceId" },
	actions: ["findBySlot", "create", "incrementMany"],
});

describe("the columns of an import, with the formulas of plans (#665)", () => {
	for (const [formulas, Entity, repository, access, left] of [
		[
			"planned, seated and billable",
			Workspace,
			Workspaces,
			["subscribe", "changePlan", "manageBilling", "billingEvent"],
			["plan", "customerId", "subscriptionStatus"],
		],
		[
			"metered",
			Usage,
			Usages,
			["usageGet", "meterUse"],
			["slot", "meter", "periodStart", "used"],
		],
	] as const) {
		test(`are those of create, with ${formulas} (#665)`, () => {
			// A create that cannot be made takes no column.
			let input: string[] = [];
			try {
				const { create } = (resourceOf as Loose)(repository, {
					path: "/items",
					actions: ["create"],
					access: Object.fromEntries(
						["create", ...access].map((name) => [
							name,
							name === "create" || name === "billingEvent"
								? open
								: {
										scopes: ["billing:manage"],
										tenant: { context: "workspaceId" },
									},
						]),
					),
				})(StdUseCases.context);
				input = Object.keys(create.blueprint.properties);
			} catch (error) {
				expect(String(error)).toContain('"create"');
			}
			const taken = Object.keys((Entity as Loose).blueprint.properties)
				.flatMap((key) => [key, `${key}Id`])
				.filter((column) => {
					try {
						(StdUseCases.context.import as Loose)(repository, {
							columns: [column],
						});
						return true;
					} catch {
						return false;
					}
				});
			expect(taken.sort()).toEqual(input.sort());
			for (const key of left) expect(taken).not.toContain(key);
		});
	}
});
