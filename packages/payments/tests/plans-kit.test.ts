import { describe, expect, it, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
} from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import manifest from "../package.json";
import { PlanFormulas, Planned } from "../src/plans";
import { stripe } from "../src/std";
import {
	STRIPE_TEST_KEY,
	stripeServer,
	subscribeStripe,
} from "./fixtures/stripe-server";
import { plansApp } from "./plans.fixtures";

const { planned } = PlanFormulas.context;
const provider = inMemoryProvider();
const Named = blueprintOf((ctx) => ({ name: ctx.text }));
const plans = {
	free: { limits: { exports: 1 } },
	pro: { price: "price_pro" },
};
class Workspace extends entityOf(Named, {
	name: "Workspace",
	formulas: [planned({ plans } as never)],
}) {}
const Workspaces = repositoryOf({
	entity: Workspace,
	provider,
	actions: ["findById"],
});
const access = {
	scopes: ["billing:manage"],
	tenant: { context: "workspaceId" },
};
const named = (name: string) => (formulas: never) =>
	entityOf(Named, { name, formulas });

formulaContract({ describe, it, expect } as never, PlanFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		planned: { entity: named("Team"), options: { plans } },
		seated: {
			entity: (formulas: never[]) =>
				entityOf(Named, {
					name: "Crew",
					formulas: [planned({ plans } as never), ...formulas],
				}),
		},
		billable: {
			entity: (formulas: never[]) =>
				entityOf(Named, {
					name: "Account",
					formulas: [planned({ plans } as never), ...formulas],
				}),
			options: { returnUrl: "https://app.test/billing" },
			access,
		},
		metered: {
			access,
			entity: (formulas: never) =>
				entityOf(
					blueprintOf((ctx) => ({
						workspaceId: ctx.string,
						tenant: optionalOf(Workspace),
					})),
					{ name: "Count", formulas },
				),
			options: { meters: { exports: "month" } },
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider,
					relations: [Workspaces],
					scope: { key: "workspaceId", context: "workspaceId" },
					actions: ["findBySlot", "create", "incrementMany"],
				} as never),
		},
	},
} as never);

const refusedBy = (declare: () => unknown): string => {
	try {
		declare();
	} catch (error) {
		return (error as Error).message;
	}
	return "accepted";
};

test("plans that say nothing clear are refused when they are read (#658)", () => {
	const reading = (options: object) => () => {
		class Tenant extends entityOf(Named, {
			name: "Tenant",
			formulas: [planned(options as never)],
		}) {}
		return (new Tenant({ name: "x" }) as unknown as { currentPlan: string })
			.currentPlan;
	};
	expect(refusedBy(reading({ plans }))).toBe("accepted");
	expect(refusedBy(reading({ plans: { basic: {} } }))).toContain('no "free"');
	expect(refusedBy(reading({ plans: { basic: {} }, free: "basic" }))).toBe(
		"accepted",
	);
	expect(refusedBy(reading({ plans: { free: { price: "p" } } }))).toContain(
		"nobody pays",
	);
	expect(
		refusedBy(
			reading({ plans: { free: {}, a: { price: "p" }, b: { price: "p" } } }),
		),
	).toContain("two plans");
	for (const plan of [{ seats: 0 }, { seats: "many" }, { limits: { a: -1 } }]) {
		expect(refusedBy(reading({ plans: { free: plan } }))).not.toBe("accepted");
	}
});

test("a plan that is not known any more is the free one (#658)", () => {
	const tenant = new Workspace({
		name: "x",
		plan: "gone",
	} as never) as never as {
		currentPlan: string;
		planSeats: number;
		planLimit(name: string): unknown;
	};
	expect(tenant.currentPlan).toBe("free");
	expect(tenant.planSeats).toBe(0);
	expect(tenant.planLimit("exports")).toBe(1);
	expect(tenant.planLimit("constructor")).toBeUndefined();
	expect(Planned.name).toBe("planned");
});

test("the webhook reads the subscription of Stripe with no option (#658)", async () => {
	const server = stripeServer();
	const gateway = stripe({
		secretKey: STRIPE_TEST_KEY,
		fetch: server.fetch,
	} as never);
	const app = await plansApp(undefined, gateway as never);
	const { id } = await app.tenantOf("one");
	const { redirectUrl } = await app.run(
		"subscribe",
		{ plan: "pro" },
		{ workspaceId: id },
	);
	const session = String(redirectUrl).split("/").at(-1) as string;
	const subscription = subscribeStripe(session);
	const of = (object: object) =>
		app
			.run("billingEvent", { data: { object } })
			.then(({ outcomes }: { outcomes: string[] }) => outcomes);
	expect(await of({ id: "cs_1", subscription })).toEqual(["changed"]);
	expect((await app.read(id)).currentPlan).toBe("pro");
	expect(await of({ id: subscription })).toEqual(["none"]);
	expect(
		await of({
			id: "in_1",
			parent: { subscription_details: { subscription } },
		}),
	).toEqual(["none"]);
	expect(await of({ id: "ch_1" })).toEqual([]);
});
