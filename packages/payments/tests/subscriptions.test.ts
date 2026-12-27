import { describe, expect, spyOn, test } from "bun:test";
import {
	card,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	type PaymentEvent,
	PaymentGatewayFailed,
	PaymentNotFound,
	paymentGatewayOf,
	paymentRouterOf,
	type Subscription,
} from "@afora/payments";
import { stripe } from "@afora/payments/std";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import invoiceFailed from "./fixtures/stripe/event-invoice-payment-failed.json";
import subscriptionCreated from "./fixtures/stripe/event-subscription-created.json";
import subscriptionUpdated from "./fixtures/stripe/event-subscription-updated.json";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeServer,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

type Json = Record<string, unknown>;

const FIRST_END = new Date(1799539200 * 1000);
const SECOND_END = new Date(1802217600 * 1000);

function stripeOver() {
	const server = stripeServer();
	const gateway = stripe({
		secretKey: STRIPE_TEST_KEY,
		webhookSecrets: STRIPE_WEBHOOK_SECRET,
		fetch: server.fetch,
	});
	const deliver = (event: unknown) =>
		gateway.verifyWebhook(
			stripeWebhookOf(JSON.stringify(event), {
				timestamp: Math.floor(Date.now() / 1000),
			}),
		);
	return { server, gateway, deliver };
}

/** `event` with its object, and what it says changed, changed. */
function changed(event: unknown, object: Json, previous?: Json) {
	const copy = structuredClone(event) as {
		data: { object: Json; previous_attributes?: Json };
	};
	Object.assign(copy.data.object, object);
	if (previous !== undefined) copy.data.previous_attributes = previous;
	return copy;
}

const started: Subscription = {
	id: "sub_1Fixture",
	plan: "price_Fixture",
	customer: "cus_Fixture",
	status: "active",
	currentPeriodEnd: FIRST_END,
	cancelAtPeriodEnd: false,
	reference: "account-1",
};

describe("the Stripe adapter gives the changes of a subscription", () => {
	test("a subscription created active is subscription.started (#559)", async () => {
		const { deliver } = stripeOver();
		expect(await deliver(subscriptionCreated)).toEqual([
			{
				type: "subscription.started",
				id: "evt_sub_created_fixture",
				method: "card",
				subscription: started,
			},
		]);
	});

	test("one created incomplete starts when its first payment goes through (#559)", async () => {
		const { deliver } = stripeOver();
		expect(
			await deliver(changed(subscriptionCreated, { status: "incomplete" })),
		).toEqual([]);
		const [event] = await deliver(
			changed(subscriptionUpdated, {}, { status: "incomplete" }),
		);
		expect(event?.type).toBe("subscription.started");
	});

	test("a renewal, a change of plan and a scheduled cancellation are subscription.updated (#559)", async () => {
		const { deliver } = stripeOver();
		expect(await deliver(subscriptionUpdated)).toEqual([
			{
				type: "subscription.updated",
				id: "evt_sub_updated_fixture",
				method: "card",
				subscription: { ...started, currentPeriodEnd: SECOND_END },
			},
		]);
		const plan = structuredClone(subscriptionUpdated);
		for (const item of plan.data.object.items.data) item.price.id = "price_Pro";
		expect(await deliver(plan)).toMatchObject([
			{ type: "subscription.updated", subscription: { plan: "price_Pro" } },
		]);
		expect(
			await deliver(
				changed(
					subscriptionUpdated,
					{ cancel_at_period_end: true },
					{ cancel_at_period_end: false },
				),
			),
		).toMatchObject([
			{
				type: "subscription.updated",
				subscription: { status: "active", cancelAtPeriodEnd: true },
			},
		]);
	});

	test("a cancellation dated at the end of the period is cancelAtPeriodEnd, a later one is not (#559)", async () => {
		const { deliver } = stripeOver();
		const end = SECOND_END.getTime() / 1000;
		for (const [cancelAt, expected] of [
			[end, true],
			[end + 86_400, false],
		] as const) {
			expect(
				await deliver(changed(subscriptionUpdated, { cancel_at: cancelAt })),
			).toMatchObject([{ subscription: { cancelAtPeriodEnd: expected } }]);
		}
	});

	test("a failed renewal is subscription.payment_failed, and past_due, not incomplete (#559)", async () => {
		const { server, deliver, gateway } = stripeOver();
		server.keepSubscription({
			...subscriptionUpdated.data.object,
			status: "past_due",
		});
		const pastDue: Subscription = {
			...started,
			status: "past_due",
			currentPeriodEnd: SECOND_END,
		};
		expect(await deliver(invoiceFailed)).toEqual([
			{
				type: "subscription.payment_failed",
				id: "evt_invoice_failed_fixture",
				method: "card",
				subscription: pastDue,
			},
		]);
		expect(await gateway.findSubscription("sub_1Fixture")).toEqual(pastDue);
		for (const [status, expected] of [
			["past_due", "past_due"],
			["unpaid", "past_due"],
			["incomplete", "incomplete"],
			["trialing", "active"],
		] as const) {
			expect(
				await deliver(changed(subscriptionUpdated, { status })),
			).toMatchObject([
				{ type: "subscription.updated", subscription: { status: expected } },
			]);
		}
	});

	test("an unpaid subscription is past_due as before, and says that no retry is left (#658)", async () => {
		const { server, gateway } = stripeOver();
		const found = async (status: string) => {
			server.keepSubscription({ ...subscriptionUpdated.data.object, status });
			return gateway.findSubscription("sub_1Fixture");
		};
		expect(await found("unpaid")).toMatchObject({
			status: "past_due",
			retriesEnded: true,
		});
		for (const status of ["past_due", "active", "canceled"]) {
			expect(await found(status)).not.toHaveProperty("retriesEnded");
		}
	});

	test("the bodies of API versions before 2025-03-31 are read too (#559)", async () => {
		const { server, deliver } = stripeOver();
		const old = structuredClone(subscriptionUpdated) as unknown as {
			data: { object: Json & { items: { data: Json[] } } };
		};
		for (const item of old.data.object.items.data) {
			delete item.current_period_end;
			delete item.current_period_start;
		}
		old.data.object.current_period_end = SECOND_END.getTime() / 1000;
		expect(await deliver(old)).toMatchObject([
			{ subscription: { currentPeriodEnd: SECOND_END } },
		]);
		server.keepSubscription(old.data.object);
		const { parent: _, ...invoice } = invoiceFailed.data.object;
		expect(
			await deliver({
				...invoiceFailed,
				data: { object: { ...invoice, subscription: "sub_1Fixture" } },
			}),
		).toMatchObject([
			{
				type: "subscription.payment_failed",
				subscription: { id: "sub_1Fixture" },
			},
		]);
	});

	test("a failed invoice of no subscription gives nothing, and makes no call (#559)", async () => {
		const { server, deliver } = stripeOver();
		expect(await deliver(changed(invoiceFailed, { parent: null }))).toEqual([]);
		expect(server.requests).toEqual([]);
	});
});

describe("the read of the subscription of a failed invoice", () => {
	const webhookOf = (event: unknown) =>
		stripeWebhookOf(JSON.stringify(event), {
			timestamp: Math.floor(Date.now() / 1000),
		});
	const over = (
		fetch: (url: string, init?: RequestInit) => Promise<Response>,
	) =>
		stripe({
			secretKey: STRIPE_TEST_KEY,
			webhookSecrets: STRIPE_WEBHOOK_SECRET,
			connectedAccounts: true,
			fetch,
		});

	test("names the connected account of the event, and only then (#559)", async () => {
		const accounts: (string | null)[] = [];
		const gateway = over(async (_url, init) => {
			accounts.push(new Headers(init?.headers).get("stripe-account"));
			return Response.json(subscriptionUpdated.data.object);
		});
		expect(
			await gateway.verifyWebhook(
				webhookOf({ ...invoiceFailed, account: "acct_Fixture" }),
			),
		).toMatchObject([{ type: "subscription.payment_failed" }]);
		await gateway.verifyWebhook(webhookOf(invoiceFailed));
		expect(accounts).toEqual(["acct_Fixture", null]);
	});

	test("gives no event for a subscription the key cannot see, and throws any other failure (#559)", async () => {
		const { deliver } = stripeOver();
		expect(await deliver(invoiceFailed)).toEqual([]);
		for (const status of [401, 403, 429, 500]) {
			await expect(
				over(async () =>
					Response.json({ error: { type: "api_error" } }, { status }),
				).verifyWebhook(webhookOf(invoiceFailed)),
			).rejects.toBeInstanceOf(PaymentGatewayFailed);
		}
	});

	test("has a time limit, for the answer and for its body (#559)", async () => {
		const real = AbortSignal.timeout.bind(AbortSignal);
		const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() =>
			real(20),
		);
		try {
			const signals: unknown[] = [];
			for (const answer of [
				() => new Promise<Response>(() => {}),
				async () => new Response(new ReadableStream({ start() {} })),
			]) {
				const gateway = over((_url, init) => {
					signals.push(init?.signal);
					return answer();
				});
				await expect(
					gateway.verifyWebhook(webhookOf(invoiceFailed)),
				).rejects.toBeInstanceOf(PaymentGatewayFailed);
			}
			expect(signals.every((each) => each instanceof AbortSignal)).toBe(true);
			expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
		} finally {
			timeout.mockRestore();
		}
	});
});

/** An application's copy, kept as docs/payments.md says: read, then store. */
function copyOf(gateway: MemoryGateway) {
	const copies = new Map<string, Subscription>();
	return {
		copies,
		async receive(event: PaymentEvent) {
			const [verified] = await gateway.verifyWebhook(
				await gateway.webhookOf([event]),
			);
			if (verified === undefined || !verified.type.startsWith("subscription."))
				throw new Error("no subscription event");
			const id =
				verified.type === "subscription.cancelled"
					? verified.subscriptionId
					: "subscription" in verified
						? verified.subscription.id
						: "";
			copies.set(id, await gateway.findSubscription(id));
			return verified;
		},
	};
}

describe("the in-memory gateway raises the events of a subscription", () => {
	test("renewal, a failed renewal and its recovery, with no network (#559)", async () => {
		const gateway = memoryGateway();
		const { copies, receive } = copyOf(gateway);
		const { id, currentPeriodEnd } = await gateway.subscribe(
			"plan",
			"customer",
		);
		const end = (currentPeriodEnd as Date).getTime();

		const first = await receive(gateway.raise("subscription.started", id));
		expect(first).toMatchObject({
			type: "subscription.started",
			method: "card",
			subscription: { id, status: "active", currentPeriodEnd },
		});
		await receive(gateway.raise("subscription.updated", id));
		expect(copies.get(id)?.currentPeriodEnd?.getTime()).toBeGreaterThan(end);

		await receive(gateway.raise("subscription.payment_failed", id));
		expect(copies.get(id)?.status).toBe("past_due");
		await receive(gateway.raise("subscription.updated", id));
		expect(copies.get(id)?.status).toBe("active");

		await receive(
			gateway.raise("subscription.updated", id, { cancelAtPeriodEnd: true }),
		);
		expect(copies.get(id)).toMatchObject({
			status: "active",
			cancelAtPeriodEnd: true,
		});
		const last = await receive(gateway.raise("subscription.cancelled", id));
		expect(Object.keys(last).sort()).toEqual([
			"id",
			"method",
			"subscriptionId",
			"type",
		]);
		expect(copies.get(id)?.status).toBe("cancelled");
	});

	test("an event delivered twice, and two out of order, end in the right state (#559)", async () => {
		const gateway = memoryGateway();
		const { copies, receive } = copyOf(gateway);
		const { id } = await gateway.subscribe("plan", "customer");
		const failed = gateway.raise("subscription.payment_failed", id);
		const renewed = gateway.raise("subscription.updated", id);
		await receive(renewed);
		await receive(failed);
		expect(copies.get(id)?.status).toBe("active");
		expect((await receive(failed)).id).toBe(failed.id);
		expect(copies.get(id)?.status).toBe("active");
		expect(copies.size).toBe(1);
	});

	test("a first payment that fails leaves the subscription incomplete (#559)", async () => {
		const gateway = memoryGateway();
		const { id } = await gateway.subscribe("plan", "customer");
		gateway.raise("subscription.updated", id, { status: "incomplete" });
		expect(gateway.raise("subscription.payment_failed", id)).toMatchObject({
			subscription: { status: "incomplete" },
		});
		expect(() => gateway.raise("subscription.updated", "missing")).toThrow(
			PaymentNotFound,
		);
	});
});

describe("findSubscription", () => {
	const answering = (answer: unknown) =>
		paymentGatewayOf({
			name: "answering",
			methods: [card],
			charge: () => Promise.reject(new Error("not here")),
			find: () => Promise.reject(new Error("not here")),
			capabilities: { findSubscription: async () => answer as Subscription },
		});

	test("an id that is not one is refused, and an answer that is no such subscription (#559)", async () => {
		await expect(memoryGateway().findSubscription("")).rejects.toBeInstanceOf(
			InvalidPaymentRequest,
		);
		for (const answer of [
			undefined,
			{ ...started, id: "another" },
			{ ...started, status: "canceled" },
			{ ...started, currentPeriodEnd: "2026-01-01" },
		]) {
			await expect(
				answering(answer).findSubscription("sub_1Fixture"),
			).rejects.toBeInstanceOf(InvalidPaymentResponse);
		}
		expect(await answering(started).findSubscription("sub_1Fixture")).toEqual(
			started,
		);
	});

	test("a router over two in-memory gateways finds the subscription of each (#559)", async () => {
		const first = memoryGateway({ methods: ["card"] });
		const second = memoryGateway({ methods: ["pix"] });
		const router = paymentRouterOf({ card: first, pix: second });
		const one = await first.subscribe("plan_1", "customer_1");
		const two = await second.subscribe("plan_2", "customer_2");
		expect((await router.findSubscription(one.id)).plan).toBe("plan_1");
		expect((await router.findSubscription(two.id)).plan).toBe("plan_2");
	});

	test("a router asks each gateway that declares it until one has the subscription (#559)", async () => {
		const none = memoryGateway({ methods: ["pix"], capabilities: [] });
		const first = memoryGateway({ methods: ["card"] });
		const router = paymentRouterOf({ pix: none, card: first });
		const { id } = await first.subscribe("plan", "customer");
		expect(router.has("findSubscription")).toBe(true);
		expect((await router.findSubscription(id)).id).toBe(id);
		await expect(router.findSubscription("missing")).rejects.toBeInstanceOf(
			PaymentNotFound,
		);
		const without = paymentRouterOf({ pix: none });
		expect(without.has("findSubscription")).toBe(false);
		await expect(without.findSubscription(id)).rejects.toBeInstanceOf(
			PaymentCapabilityMissing,
		);
	});
});
