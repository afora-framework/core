import { expect, spyOn, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryLogProvider,
	repositoryOf,
	Serial,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import type { SubscriptionCheckoutRequest } from "../src/index";
import { billingEvent, meterUse, PlanFormulas, subscribe } from "../src/plans";
import { memoryGateway } from "../src/testing";
import { plansApp, refusalOf, repositories } from "./plans.fixtures";

const status = async (call: Promise<unknown>) => {
	const error = await refusalOf(call);
	return error === undefined ? 200 : statusOf(error);
};

/** A member of `id` with the role `reader`, who joined by an invitation. */
async function joined(
	app: Awaited<ReturnType<typeof plansApp>>,
	{ id, owner }: { id: string; owner: string },
	name: string,
) {
	await app.run(
		"invite",
		{ email: `${name}@example.com`, role: "reader" },
		{ userId: owner, workspaceId: id },
	);
	await app.App.deliveries.drain();
	const userId = await app.person(name);
	const token = app.outbox.at(-1);
	return {
		userId,
		join: () => app.run("join", { token }, { userId }),
	};
}

test("a member without the billing role gets a 403 from every billing use case (#658)", async () => {
	const app = await plansApp();
	const one = await app.tenantOf("one");
	const reader = await joined(app, one, "reader");
	await reader.join();
	const other = await app.tenantOf("other");
	await app.told((await app.subscribed(one.id)).event);
	for (const [path, body] of [
		["/workspaces/billing/subscribe", { plan: "pro" }],
		["/workspaces/billing/plan", { plan: "small" }],
		["/workspaces/billing/portal", {}],
	] as const) {
		// A role of this tenant without the scope, and an owner of another one.
		for (const subject of [reader.userId, other.owner]) {
			expect((await app.call(path, subject, one.id, body)).status).toBe(403);
		}
	}
	const portal = await app.call(
		"/workspaces/billing/portal",
		one.owner,
		one.id,
		{},
	);
	expect(portal.status).toBe(200);
	expect(portal.body.redirectUrl).toContain("/portal/");
	// Whose billing it is comes from the access, and where it leads from the declaration.
	for (const extra of [
		{ id: one.id },
		{ customerId: "customer_other" },
		{ returnUrl: "https://elsewhere.test" },
	]) {
		expect(
			(
				await app.call(
					"/workspaces/billing/portal",
					other.owner,
					other.id,
					extra,
				)
			).status,
		).toBe(400);
	}
	expect(
		(await app.call("/workspaces/billing/portal", other.owner, other.id, {}))
			.status,
	).toBe(409);
});

test("what a plan lets do is read from the tenant on each request, never from a token (#658)", async () => {
	const app = await plansApp();
	const { id, owner } = await app.tenantOf("one");
	const report = (scopes: string[] = []) =>
		app.call("/report", owner, id, undefined, scopes);
	expect((await report()).status).toBe(403);
	expect((await report(["plan:reports"])).status).toBe(403);
	const { id: subscriptionId, event } = await app.subscribed(id);
	await app.told(event);
	expect((await report()).status).toBe(200);
	await app.told(app.gateway.raise("subscription.cancelled", subscriptionId));
	expect((await report()).status).toBe(403);
});

test("no input chooses the plan or the customer of a new tenant (#658)", async () => {
	const app = await plansApp();
	const userId = await app.person("eve");
	for (const extra of [
		{ plan: "pro" },
		{ customerId: "customer_other" },
		{ subscriptionStatus: "active" },
	]) {
		expect(
			await status(app.run("create", { name: "x", ...extra }, { userId })),
		).toBe(400);
	}
});

test("events in any order leave what the gateway says, and a late renewal keeps the plan (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const { id: subscriptionId, event } = await app.subscribed(id);
	const late = app.gateway.raise("subscription.payment_failed", subscriptionId);
	expect(await app.told(late)).toEqual(["changed"]);
	expect(await app.read(id)).toMatchObject({
		currentPlan: "pro",
		subscriptionStatus: "past_due",
	});
	// The one before it comes after, and says "active".
	expect(await app.told(event)).toEqual(["none"]);
	expect((await app.read(id)).subscriptionStatus).toBe("past_due");
	const paused = app.gateway.raise("subscription.updated", subscriptionId, {
		status: "incomplete",
	});
	await app.told(paused);
	expect((await app.read(id)).currentPlan).toBe("free");
});

test("a second subscription does not take the place of the one in force, and one that comes after it does (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	// Two pages open at once, and both paid.
	const first = await app.subscribed(id, "pro");
	const second = await app.subscribed(id, "small");
	await app.told(first.event);
	expect(
		await status(app.run("subscribe", { plan: "pro" }, { workspaceId: id })),
	).toBe(409);
	expect(await app.told(second.event)).toEqual(["other"]);
	expect(await app.told(second.event)).toEqual(["none"]);
	const flagged = await app.read(id);
	expect(flagged).toMatchObject({
		currentPlan: "pro",
		subscriptionId: first.id,
	});
	expect(flagged.billingIssue).toContain(second.id);
	// The end of the first is not told yet, and the gateway already knows it.
	const ended = app.gateway.raise("subscription.cancelled", first.id);
	expect(await app.told(second.event)).toEqual(["changed"]);
	expect(await app.told(ended)).toEqual(["none"]);
	const kept = await app.read(id);
	expect(kept).toMatchObject({
		currentPlan: "small",
		subscriptionId: second.id,
	});
	expect(kept.billingIssue).toBeUndefined();
});

test("what is written of a second subscription stays until that one ends (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const first = await app.subscribed(id, "pro");
	const second = await app.subscribed(id, "small");
	await app.told(first.event);
	await app.told(second.event);
	const issue = async () => (await app.read(id)).billingIssue;
	await app.told(app.gateway.raise("subscription.updated", first.id));
	expect(await issue()).toContain(second.id);
	await app.told(
		app.gateway.raise("subscription.updated", first.id, { plan: "price_old" }),
	);
	expect(await issue()).toContain(second.id);
	expect(await issue()).toContain("price_old");
	await app
		.run("changePlan", { plan: "pro" }, { workspaceId: id })
		.catch(() => undefined);
	const ended = app.gateway.raise("subscription.cancelled", second.id);
	expect(await app.told(ended)).toEqual(["other"]);
	expect(await app.told(ended)).toEqual(["none"]);
	expect(await issue()).toBeUndefined();
	expect((await app.read(id)).currentPlan).toBe("pro");
});

test("when the subscription in force ends, another that is paid takes its place (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const first = await app.subscribed(id, "pro");
	const second = await app.subscribed(id, "small");
	await app.told(first.event);
	await app.told(second.event);
	const ended = app.gateway.raise("subscription.cancelled", first.id);
	expect(await app.told(ended)).toEqual(["changed"]);
	expect(await app.told(ended)).toEqual(["none"]);
	const tenant = await app.read(id);
	expect(tenant).toMatchObject({
		currentPlan: "small",
		subscriptionId: second.id,
	});
	expect(tenant.billingIssue).toBeUndefined();
});

test("a subscription is of the tenant who opened its page, whatever an event says (#658)", async () => {
	const app = await plansApp();
	const one = await app.tenantOf("one");
	const other = await app.tenantOf("other");
	const { id } = await app.subscribed(one.id);
	const forged = {
		type: "subscription.started",
		subscription: { id, reference: other.id, plan: "price_pro" },
	};
	await app.told(forged);
	expect((await app.read(other.id)).currentPlan).toBe("free");
	expect((await app.read(one.id)).currentPlan).toBe("pro");
	for (const body of [
		{},
		{ events: "x" },
		{ events: [{ subscriptionId: "sub_nobody" }] },
		{ data: { object: { id: 5 } } },
	]) {
		expect((await app.run("billingEvent", body)).outcomes).toEqual([]);
	}
	// Nor does an answer show the ids.
	expect(JSON.stringify(await app.read(one.id))).not.toContain(id);
});

test("a price that no plan has gives the free one, and says so (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const { id: subscriptionId } = await app.subscribed(id);
	const event = app.gateway.raise("subscription.updated", subscriptionId, {
		plan: "price_old",
	});
	await app.told(event);
	const tenant = await app.read(id);
	expect(tenant.currentPlan).toBe("free");
	expect(tenant.billingIssue).toContain("price_old");
});

test("changing the plan gives the one the gateway says, and needs a subscription (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const change = (plan: string) =>
		app.run("changePlan", { plan }, { workspaceId: id });
	expect(await status(change("small"))).toBe(409);
	await app.told((await app.subscribed(id)).event);
	expect(await change("small")).toEqual({ plan: "small" });
	expect((await app.read(id)).currentPlan).toBe("small");
	// The free plan is not sold: a subscription ends in the page of the gateway.
	for (const plan of ["free", "none", "price_pro"]) {
		expect(await status(change(plan))).toBe(400);
	}
});

test("a smaller plan removes nobody and takes nobody more, and who leaves gives the seat back (#658)", async () => {
	const app = await plansApp();
	const one = await app.tenantOf("one");
	const context = { userId: one.owner, workspaceId: one.id };
	const { id: subscriptionId, event } = await app.subscribed(one.id);
	await app.told(event);
	const members = [];
	for (const name of ["a", "b", "c"]) {
		const member = await joined(app, one, name);
		if (name !== "c") await member.join();
		members.push(member);
	}
	await app.told(app.gateway.raise("subscription.cancelled", subscriptionId));
	const count = async () =>
		(await app.rows.Members.findMany({ where: { teamId: one.id } })).length;
	expect(await count()).toBe(3);
	// Neither the invitation that was open nor a new one gets in.
	expect(await status(members[2]?.join() as Promise<unknown>)).toBe(409);
	const invite = () =>
		app.run("invite", { email: "d@example.com", role: "reader" }, context);
	const error = await refusalOf(invite());
	expect(error?.name).toBe("TeamSeatsTaken");
	expect(error?.details).toMatchObject({ seats: 2, members: 3 });
	for (const { userId } of members.slice(0, 2)) {
		await app.run("remove", { memberId: userId }, context);
	}
	expect(await count()).toBe(1);
	// The seat left is for the invitation that is open.
	await members[2]?.join();
	expect(await count()).toBe(2);
});

test("a limit a plan does not declare is refused, 0 too, and one without an end is not (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const use = (meter: string, by = 1) =>
		refusalOf(app.run("meterUse", { meter, by }, { workspaceId: id }));
	expect((await use("calls"))?.name).toBe("Forbidden");
	expect(statusOf(await use("calls"))).toBe(403);
	// More at once than what is left takes nothing.
	expect(statusOf(await use("exports", 3))).toBe(429);
	expect(await use("exports", 2)).toBeUndefined();
	await app.told((await app.subscribed(id)).event);
	expect(await use("calls", 1_000_000)).toBeUndefined();
	expect((await app.run("usageGet", {}, { workspaceId: id })).items).toEqual([
		expect.objectContaining({ meter: "exports", used: 2, limit: 5 }),
		expect.objectContaining({
			meter: "calls",
			used: 1_000_000,
			unlimited: true,
			resetsAt: "2026-12-31T00:00:00.000Z",
		}),
	]);
	await app.run("changePlan", { plan: "small" }, { workspaceId: id });
	expect(statusOf(await use("exports"))).toBe(403);
	for (const by of [0, -1, 1.5]) {
		expect(statusOf(await use("exports", by))).toBe(400);
	}
});

test("a count is of one tenant, and a member of another does not read or make it (#658)", async () => {
	const app = await plansApp();
	const one = await app.tenantOf("one");
	const other = await app.tenantOf("other");
	const use = { meter: "exports", by: 2 };
	expect((await app.call("/usage/use", other.owner, one.id, use)).status).toBe(
		403,
	);
	expect((await app.call("/usage", other.owner, one.id)).status).toBe(403);
	expect((await app.call("/usage/use", one.owner, one.id, use)).status).toBe(
		200,
	);
	const past = await app.call("/usage/use", one.owner, one.id, use);
	expect(past.status).toBe(429);
	expect((await app.call("/usage", other.owner, other.id)).body).toMatchObject({
		plan: "free",
		items: [{ meter: "exports", used: 0 }, { meter: "calls" }],
	});
});

test("what cannot be right is refused when it is declared (#658)", () => {
	const message = (declare: () => unknown): string => {
		try {
			declare();
		} catch (error) {
			return (error as Error).message;
		}
		return "accepted";
	};
	const provider = inMemoryProvider();
	const Workspaces = repositoryOf({
		entity: repositories.Workspaces.entity,
		provider,
		actions: ["findById"],
	} as never) as never;
	const urls = { returnUrl: "https://app.test" };
	const tenant = { context: "workspaceId" };
	for (const access of [
		undefined,
		{ public: true },
		{ context: { userId: "subject" } },
		{ scopes: ["billing:manage"] },
	]) {
		expect(
			message(() => subscribe.make(Workspaces, { ...urls, access } as never)),
		).toContain("a scope in the tenant");
	}
	expect(
		message(() =>
			subscribe.make(Workspaces, {
				access: { scopes: ["billing:manage"], tenant },
			} as never),
		),
	).toContain("returnUrl");
	expect(
		message(() =>
			meterUse.make(
				repositories.Usages as never,
				{ access: { public: true } } as never,
			),
		),
	).toContain("a scope in the tenant");
});

test("a gateway that cannot do it says so, and nothing changes (#658)", async () => {
	const app = await plansApp(
		undefined,
		memoryGateway({ capabilities: ["findSubscription", "verifyWebhook"] }),
	);
	const { id } = await app.tenantOf("one");
	expect(
		(
			await refusalOf(
				app.run("subscribe", { plan: "pro" }, { workspaceId: id }),
			)
		)?.name,
	).toBe("PaymentCapabilityMissing");
	expect((await app.read(id)).currentPlan).toBe("free");
});

test("a use is counted before it is made, and not when it fails in a transaction (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const context = { workspaceId: id };
	const used = async () =>
		(await app.run("usageGet", {}, context)).items[0].used;
	expect(await status(app.run("export", { fails: true }, context))).toBe(409);
	expect(await used()).toBe(0);
	await app.run("export", { fails: false }, context);
	await app.run("export", { fails: false }, context);
	expect(await used()).toBe(2);
	expect(await status(app.run("export", { fails: false }, context))).toBe(429);
});

test("a renewal that is not paid is paid first, and then the plan changes (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const { id: subscriptionId, event } = await app.subscribed(id, "small");
	await app.told(event);
	const change = () =>
		app.run("changePlan", { plan: "pro" }, { workspaceId: id });
	const late = app.gateway.raise("subscription.payment_failed", subscriptionId);
	// Before the event is told as after it: the gateway says it.
	expect(await status(change())).toBe(409);
	await app.told(late);
	expect(await status(change())).toBe(409);
	expect(app.gateway.calls()).not.toContain("changeSubscription");
	expect((await app.read(id)).currentPlan).toBe("small");
	await app.told(app.gateway.raise("subscription.updated", subscriptionId));
	expect(await change()).toEqual({ plan: "pro" });
});

test("when the retries of a renewal are over the plan is the free one, until it is paid (#658)", async () => {
	const app = await plansApp();
	const { id } = await app.tenantOf("one");
	const { id: subscriptionId, event } = await app.subscribed(id);
	await app.told(event);
	const over = app.gateway.raise("subscription.updated", subscriptionId, {
		status: "past_due",
		retriesEnded: true,
	});
	expect(await app.told(over)).toEqual(["changed"]);
	expect(await app.read(id)).toMatchObject({
		currentPlan: "free",
		subscriptionStatus: "unpaid",
	});
	await app.told(app.gateway.raise("subscription.updated", subscriptionId));
	expect(await app.read(id)).toMatchObject({
		currentPlan: "pro",
		subscriptionStatus: "active",
	});
});

/** A gateway that can be changed for another account, or made to fail, while the application runs. */
function changeable() {
	const state = {
		now: memoryGateway(),
		/** What `findSubscription` does with these ids, in place of answering. */
		find: new Map<string, () => Promise<never>>(),
	};
	const gateway = new Proxy({} as ReturnType<typeof memoryGateway>, {
		get: (_, key) => {
			if (key === "subscriptionCheckout") {
				// As a provider does, which knows the customers it made.
				return async (request: SubscriptionCheckoutRequest) => {
					const { customer, returnUrl } = request;
					if (customer !== undefined) {
						await state.now.customerPortal({ customer, returnUrl });
					}
					return state.now.subscriptionCheckout(request);
				};
			}
			if (key === "findSubscription") {
				return (id: string) =>
					state.find.get(id)?.() ?? state.now.findSubscription(id);
			}
			return Reflect.get(state.now, key);
		},
		has: (_, key) => Reflect.has(state.now, key),
	});
	return { state, gateway };
}

test("a subscription the gateway does not know does not stand in the way of a new one (#658)", async () => {
	const { state, gateway } = changeable();
	const app = await plansApp(undefined, gateway);
	const { id } = await app.tenantOf("one");
	await app.told((await app.subscribed(id, "small")).event);
	state.now = memoryGateway();
	const { id: second, event } = await app.subscribed(id, "pro");
	expect(await app.told(event)).toEqual(["changed"]);
	expect(await app.read(id)).toMatchObject({
		currentPlan: "pro",
		subscriptionId: second,
	});
});

test("a flagged subscription the gateway does not know does not keep a plan that ended (#658)", async () => {
	const { state, gateway } = changeable();
	const app = await plansApp(undefined, gateway);
	const { id } = await app.tenantOf("one");
	const first = await app.subscribed(id, "pro");
	const second = await app.subscribed(id, "small");
	await app.told(first.event);
	await app.told(second.event);
	const other = memoryGateway();
	state.find.set(second.id, () => other.findSubscription(second.id) as never);
	expect(
		await app.told(app.gateway.raise("subscription.cancelled", first.id)),
	).toEqual(["changed"]);
	const tenant = await app.read(id);
	expect(tenant.currentPlan).toBe("free");
	expect(tenant.billingIssue).toBeUndefined();
});

test("a gateway that fails or does not answer ends no subscription (#658)", async () => {
	const { state, gateway } = changeable();
	const app = await plansApp(undefined, gateway);
	const { id } = await app.tenantOf("one");
	const first = await app.subscribed(id, "small");
	const second = await app.subscribed(id, "pro");
	await app.told(first.event);
	const timer = globalThis.setTimeout;
	const waits: unknown[] = [];
	const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
		run: () => void,
		delay?: number,
	) => {
		waits.push(delay);
		return timer(run, delay === 10_000 ? 5 : delay);
	}) as never);
	try {
		for (const answer of [
			() => Promise.reject(new Error("the gateway is away")),
			() => new Promise<never>(() => {}),
		]) {
			state.find.set(first.id, answer);
			const calls = [
				app.told(second.event),
				app.run("subscribe", { plan: "pro" }, { workspaceId: id }),
				app.run("changePlan", { plan: "pro" }, { workspaceId: id }),
			];
			for (const call of calls) {
				expect(await status(call)).toBeGreaterThanOrEqual(500);
			}
			expect(await app.read(id)).toMatchObject({
				currentPlan: "small",
				subscriptionId: first.id,
			});
		}
	} finally {
		timers.mockRestore();
	}
	expect(waits).toContain(10_000);
	state.find.clear();
	// Nothing holds the row any more.
	expect(await app.told(second.event)).toEqual(["other"]);
});

test("a tenant whose id is a number gets the plan it pays (#658)", async () => {
	const { planned, billable } = PlanFormulas.context;
	class Shop extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{
			name: "Shop",
			id: Serial,
			versioned: true,
			formulas: [
				planned({ plans: { free: {}, pro: { price: "price_pro" } } } as never),
				billable({ returnUrl: "https://app.test/billing" }),
			],
		},
	) {}
	const Shops = repositoryOf({
		entity: Shop,
		actions: ["findById", "findBySubscriptionId", "create", "update"],
	});
	const gateway = memoryGateway();
	const log = memoryLogProvider();
	const App = applicationOf({
		name: "shops",
		provider: inMemoryProvider(),
		entities: { Shop },
		repositories: { Shops },
		commands: {
			Main: commandOf({
				name: "Main",
				transaction: true,
				useCases: { told: billingEvent.make(Shops as never, {} as never) },
			} as never),
		},
		services: { payments: () => gateway },
		log: { providers: [log] },
		// biome-ignore lint/suspicious/noExplicitAny: the names are those above
	} as never) as any;
	const told = async (reference: string) => {
		const { id } = await gateway.subscriptionCheckout({
			plan: "price_pro",
			reference,
			returnUrl: "https://app.test",
		});
		const events = [
			gateway.raise("subscription.started", gateway.completeCheckout(id).id),
		];
		return (
			await App.commands.Main.run(
				"told",
				JSON.parse(JSON.stringify({ events })),
			)
		).outcomes;
	};
	const { id } = await App.repositories.Shops.create({ name: "one" });
	expect(id).toBe(1);
	expect(await told("1")).toEqual(["changed"]);
	expect((await App.repositories.Shops.findById(1)).currentPlan).toBe("pro");
	// What names no tenant is told, without what it said.
	for (const reference of ["shop-secret", "9"]) {
		log.clear();
		expect(await told(reference)).toEqual(["unmatched"]);
		const lines = log.entries.filter(({ level }) => level === "warn");
		expect(lines).toHaveLength(1);
		expect(lines[0]?.event).toBe("billing-event-unmatched");
		expect(JSON.stringify(lines)).not.toMatch(/shop-secret|sub_/);
	}
});

test("a tenant that is not versioned is refused, since an update would write its old plan back (#658)", () => {
	class Loose extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{
			name: "Loose",
			formulas: [
				PlanFormulas.context.planned({
					plans: { free: {}, pro: { price: "price_pro" } },
				} as never),
				PlanFormulas.context.billable({ returnUrl: "https://app.test" }),
			],
		},
	) {}
	const Looses = repositoryOf({
		entity: Loose,
		provider: inMemoryProvider(),
		actions: ["findById", "findBySubscriptionId", "update"],
	});
	expect(() => billingEvent.make(Looses as never, {} as never)).toThrow(
		"versioned",
	);
});
