import { describe, expect, test } from "bun:test";
import type {
	PaymentEvent,
	PaymentWebhookRequest,
	Subscription,
} from "@afora/payments";
import type { MemoryGateway } from "@afora/payments/testing";
import { type Json, worldOf } from "./harness.ts";

type World = Awaited<ReturnType<typeof worldOf>>;
type Send = (request: PaymentWebhookRequest) => ReturnType<World["webhook"]>;

/** A reader who paid at the gateway, and the event that says it. */
async function paid(world: World, name = "ana") {
	const writer = await world.writer();
	const plan = await world.fetch("POST", "/plans", {
		token: writer.token,
		body: { name: "Monthly", price: 1900, gatewayPlanId: "plan_monthly" },
	});
	const reader = await world.reader(name);
	const checkout = await world.fetch("POST", "/memberships/subscribe", {
		token: reader.token,
		body: { planId: plan.body.plan.id },
	});
	const subscription: Subscription = world.gateway.completeCheckout(
		checkout.body.redirectUrl.split("/").at(-1),
	);
	const event = world.gateway.raise("subscription.started", subscription.id);
	return { reader, subscription, event };
}

const recordsOf = async (world: World, id: string) => [
	await world.app.repositories.PaymentLog.findById(id),
	await world.app.repositories.Notices.findById(id),
];

/** The request with its signature, stamp and body as they were, one of them wrong. */
const forged: Record<
	"bad" | "stale" | "modified",
	(
		gateway: MemoryGateway,
		event: PaymentEvent,
	) => Promise<PaymentWebhookRequest>
> = {
	bad: (gateway, event) =>
		gateway.webhookOf([event], {
			secret: `whsec_${btoa("another-secret-nobody-was-given!")}`,
		}),
	stale: (gateway, event) =>
		gateway.webhookOf([event], {
			timestamp: Math.floor(Date.now() / 1000) - 301,
		}),
	modified: async (gateway, event) => {
		const request = await gateway.webhookOf([event]);
		const text = new TextDecoder().decode(request.body);
		return {
			header: request.header,
			body: new TextEncoder().encode(text.replace(event.id, `${event.id}x`)),
		};
	},
};

/** 401, and nothing queued nor recorded. */
async function refused(world: World, send: Send, kind: keyof typeof forged) {
	const { event } = await paid(world);
	const answer = await send(await forged[kind](world.gateway, event));
	expect(answer.status).toBe(401);
	expect(answer.text).toContain("InvalidWebhookSignature");
	expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
	expect(await recordsOf(world, event.id)).toEqual([undefined, undefined]);
}

describe("webhook", () => {
	for (const [kind, name] of [
		["bad", "a bad signature is refused"],
		["stale", "a stale timestamp is refused"],
		["modified", "a modified body is refused"],
	] as const) {
		test(`${name} (#344)`, async () => {
			const world = await worldOf();
			await refused(world, world.webhook, kind);
		});

		test(`a wrapper that signs again gets past: ${name} (#344)`, async () => {
			const world = await worldOf();
			// What a careless endpoint amounts to: it trusts what arrives.
			const careless: Send = async (request) =>
				world.webhook(
					await world.gateway.webhookOf(
						JSON.parse(new TextDecoder().decode(request.body)).events,
					),
				);
			await expect(refused(world, careless, kind)).rejects.toThrow();
		});
	}

	test("the same event twice is recorded once (#344)", async () => {
		const world = await worldOf();
		const { event } = await paid(world);
		for (let sent = 0; sent < 2; sent++) {
			const answer = await world.webhook(
				await world.gateway.webhookOf([event]),
			);
			expect(answer.status).toBe(200);
			expect(answer.body).toEqual({ outcomes: ["queued"] });
		}
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		const [payment, notice] = await recordsOf(world, event.id);
		expect(payment?.status).toBe("active");
		expect(notice).toBeUndefined();
		const again = await world.webhook(await world.gateway.webhookOf([event]));
		expect(again.body).toEqual({ outcomes: ["recorded"] });
		expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
	});

	test("an event whose job died is recorded when the gateway sends it again (#344)", async () => {
		let down = true;
		const world = await worldOf({
			around: (gateway) => ({
				...gateway,
				findSubscription: (id) => {
					if (down) throw new Error("the gateway is down");
					return gateway.findSubscription(id);
				},
			}),
		});
		const { event } = await paid(world);
		await world.webhook(await world.gateway.webhookOf([event]));
		let dead = 0;
		for (let attempt = 0; attempt < 20 && dead === 0; attempt++) {
			dead += (await world.drain()).dead;
			world.advance(86_400_000);
		}
		expect(dead).toBe(1);
		down = false;
		const again = await world.webhook(await world.gateway.webhookOf([event]));
		expect(again.body).toEqual({ outcomes: ["queued"] });
		await world.drain();
		const [payment] = await recordsOf(world, event.id);
		expect(payment?.status).toBe("active");
	});

	test("the status in the body is not believed (#344)", async () => {
		const world = await worldOf();
		const { subscription } = await paid(world);
		const failed = world.gateway.raise(
			"subscription.payment_failed",
			subscription.id,
		);
		const lying = {
			...failed,
			subscription: {
				...subscription,
				status: "active",
				currentPeriodEnd: new Date(Date.now() + 90 * 86_400_000),
			},
		} as PaymentEvent;
		await world.webhook(await world.gateway.webhookOf([lying]));
		await world.drain();
		const [payment, notice] = await recordsOf(world, failed.id);
		expect(payment).toBeUndefined();
		expect(notice?.status).toBe("past_due");
	});

	test("an unknown subscription is 200 and records nothing (#344)", async () => {
		const world = await worldOf();
		const { event } = await paid(world);
		const unknown = {
			type: "subscription.cancelled",
			id: "evt_unknown",
			method: event.method,
			subscriptionId: "sub_nobody",
		} as PaymentEvent;
		const answer = await world.webhook(
			await world.gateway.webhookOf([unknown]),
		);
		expect(answer.status).toBe(200);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(await recordsOf(world, "evt_unknown")).toEqual([
			undefined,
			undefined,
		]);
	});

	test("garbage events are not a 500 (#344)", async () => {
		const world = await worldOf();
		const bodies: unknown[] = [
			"events",
			7,
			null,
			{},
			[],
			[1, null, "x", [], {}],
			[{ id: 5, subscriptionId: "sub" }],
			[{ id: "", subscriptionId: "sub" }],
			[{ id: "e".repeat(257), subscriptionId: "sub" }],
			[{ id: "evt_no_subscription" }],
			[{ id: "evt_bad_subscription", subscription: { id: 3 } }],
			[{ id: "evt_long", subscriptionId: "s".repeat(257) }],
			[{ id: "evt_connected", subscriptionId: "sub", account: "acct_1" }],
		];
		for (const events of bodies) {
			const answer = await world.webhook(
				await world.gateway.webhookOf(events as PaymentEvent[]),
			);
			expect(answer.status).toBeLessThan(500);
		}
		expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
	});

	test("more than 100 events are refused (#344)", async () => {
		const world = await worldOf();
		const events = (count: number) =>
			Array.from({ length: count }, (_, index) => ({
				id: `evt_${index}`,
				subscriptionId: "sub_nobody",
			})) as unknown as PaymentEvent[];
		const over = await world.webhook(
			await world.gateway.webhookOf(events(101)),
		);
		expect(over.status).toBe(422);
		expect(over.text).toContain("TooManyEvents");
		expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
		const full = await world.webhook(
			await world.gateway.webhookOf(events(100)),
		);
		expect(full.status).toBe(200);
		expect((await world.drain()).done).toBe(100);
	});

	test("a write goes on while the gateway is being asked (#344)", async () => {
		const asked = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		const world = await worldOf({
			around: (gateway) => ({
				...gateway,
				findSubscription: async (id) => {
					asked.resolve();
					await answer.promise;
					return gateway.findSubscription(id);
				},
			}),
		});
		const { event } = await paid(world);
		await world.webhook(await world.gateway.webhookOf([event]));
		const draining = world.drain();
		await asked.promise;
		// With the call inside a transaction this never ends, and the test times out.
		const bia = await world.reader("bia");
		expect(bia.id).toBeString();
		answer.resolve();
		await draining;
		expect((await recordsOf(world, event.id))[0]?.status).toBe("active");
	});

	test("what records an answer has no route (#344)", async () => {
		const world = await worldOf();
		const bia = await world.reader("bia");
		const called = await world.fetch("POST", "/billing/record", {
			token: bia.token,
			body: {
				membershipId: bia.id,
				subscriptionId: "sub",
				status: "active",
				revision: 0,
			},
		});
		expect(called.status).toBe(404);
		const response =
			await world.app.outputs.Api.build().request("/openapi.json");
		const paths = Object.keys(((await response.json()) as Json).paths);
		expect(paths).toContain("/api/billing/webhook");
		expect(paths).not.toContain("/api/billing/record");
	});
});
