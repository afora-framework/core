import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import {
	card,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	PaymentCustomerNotFound,
	PaymentNotFound,
	Payments,
	paymentGatewayOf,
	paymentRouterOf,
	type SubscriptionCheckout,
} from "@afora/payments";
import { stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import subscriptionCreated from "./fixtures/stripe/event-subscription-created.json";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeServer,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

const request = {
	plan: "price_Fixture",
	reference: "account-1",
	returnUrl: "https://shop.example/return",
};

function stripeOver() {
	const server = stripeServer();
	const gateway = stripe({
		secretKey: STRIPE_TEST_KEY,
		webhookSecrets: STRIPE_WEBHOOK_SECRET,
		fetch: server.fetch,
	});
	return { server, gateway };
}

describe("subscriptionCheckout of the Stripe adapter", () => {
	test("is a Checkout Session of mode subscription, the reference on it and on the subscription (#557)", async () => {
		const { server, gateway } = stripeOver();
		const { id, redirectUrl } = await gateway.subscriptionCheckout(request);
		expect(redirectUrl).toBe(`https://checkout.stripe.com/c/pay/${id}`);
		expect(server.requests.map(({ method, path }) => [method, path])).toEqual([
			["POST", "/v1/checkout/sessions"],
		]);
		expect(
			Object.fromEntries(new URLSearchParams(server.requests[0]?.body)),
		).toEqual({
			mode: "subscription",
			success_url: request.returnUrl,
			client_reference_id: "account-1",
			"line_items[0][price]": "price_Fixture",
			"line_items[0][quantity]": "1",
			"subscription_data[metadata][reference]": "account-1",
		});
		await gateway.subscriptionCheckout({
			...request,
			customer: "cus_Fixture",
			cancelUrl: "https://shop.example/plans",
			quantity: 3,
		});
		expect(
			Object.fromEntries(new URLSearchParams(server.requests[1]?.body)),
		).toMatchObject({
			customer: "cus_Fixture",
			cancel_url: "https://shop.example/plans",
			"line_items[0][quantity]": "3",
		});
	});

	test("later events of the subscription carry the reference (#557)", async () => {
		const { server, gateway } = stripeOver();
		const { id } = await gateway.subscriptionCheckout(request);
		const subscription = await gateway.findSubscription(server.subscribeAt(id));
		expect(subscription.reference).toBe("account-1");
		const [event] = await gateway.verifyWebhook(
			stripeWebhookOf(JSON.stringify(subscriptionCreated), {
				timestamp: Math.floor(Date.now() / 1000),
			}),
		);
		expect(event).toMatchObject({
			type: "subscription.started",
			subscription: { reference: "account-1" },
		});
	});

	test("a customer or a plan Stripe does not know has its own exception (#557)", async () => {
		const { gateway } = stripeOver();
		const unknown = await gateway
			.subscriptionCheckout({ ...request, customer: "cus_missing" })
			.catch((error) => error);
		expect(unknown).toBeInstanceOf(PaymentCustomerNotFound);
		expect(unknown.details.customer).toBe("cus_missing");
		const plan = await gateway
			.subscriptionCheckout({ ...request, plan: "price_missing" })
			.catch((error) => error);
		expect(plan).toBeInstanceOf(PaymentNotFound);
		expect(plan.details.id).toBe("price_missing");
	});

	test("what is not valid is refused before any call (#557)", async () => {
		const { server, gateway } = stripeOver();
		for (const wrong of [
			{ returnUrl: "return" },
			{ quantity: -1 },
			{ reference: "a".repeat(201) },
		]) {
			await expect(
				gateway.subscriptionCheckout({ ...request, ...wrong }),
			).rejects.toBeInstanceOf(InvalidPaymentRequest);
		}
		expect(server.requests).toEqual([]);
	});
});

describe("subscriptionCheckout of the in-memory gateway", () => {
	test("completed, it starts a subscription of a new customer, once (#557)", async () => {
		const gateway = memoryGateway();
		const { id } = await gateway.subscriptionCheckout(request);
		const subscription = gateway.completeCheckout(id);
		expect(subscription).toMatchObject({
			plan: request.plan,
			reference: "account-1",
			status: "active",
		});
		expect(subscription.customer).toStartWith("customer_memory_");
		expect(gateway.completeCheckout(id)).toEqual(subscription);
		const [event] = await gateway.verifyWebhook(
			await gateway.webhookOf([
				gateway.raise("subscription.started", subscription.id),
			]),
		);
		expect(event).toMatchObject({
			type: "subscription.started",
			subscription: { id: subscription.id, reference: "account-1" },
		});
		expect(() => gateway.completeCheckout("missing")).toThrow(PaymentNotFound);
	});
});

class Account extends entityOf(
	blueprintOf((ctx) => ({ owner: ctx.string, customer: ctx.string })),
	{ unique: ["owner"] },
) {}
const Accounts = repositoryOf({
	entity: Account,
	actions: ["create", "findByOwner"],
	provider: inMemoryProvider(),
});

/** As docs/payments.md says: the customer comes from the caller's record. */
class Subscribe extends useCaseOf({
	name: "Subscribe",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ checkout: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: { context: { userId: "subject" } },
	dependencies: { accounts: Accounts, payments: Payments },
}) {
	override async execute({
		accounts = this.dependencies.accounts,
		payments = this.dependencies.payments,
	} = {}) {
		const account = await accounts.findByOwner(this.context.userId);
		const { id } = await payments.subscriptionCheckout({
			...request,
			...(account ? { customer: account.customer } : {}),
		});
		return { checkout: id };
	}
}

describe("the customer of a subscriptionCheckout", () => {
	test("is read from the caller's record, and is a new one without a record (#557)", async () => {
		const payments = memoryGateway();
		await Accounts.create(new Account({ owner: "ana", customer: "cus_ana" }));
		const customerOf = async (userId: string) => {
			const { checkout } = await new Subscribe(
				{},
				{ context: { userId } },
			).execute({
				payments,
			});
			return payments.completeCheckout(checkout).customer;
		};
		expect(await customerOf("ana")).toBe("cus_ana");
		expect(await customerOf("bia")).toStartWith("customer_memory_");
	});
});

describe("subscriptionCheckout as a capability", () => {
	test("a gateway that does not declare it says so and throws, a router too (#557)", async () => {
		const without = memoryGateway({ methods: ["card"], capabilities: [] });
		const withIt = memoryGateway({ methods: ["pix"] });
		for (const gateway of [without, paymentRouterOf({ card: without })]) {
			expect(gateway.has("subscriptionCheckout")).toBe(false);
			await expect(
				gateway.subscriptionCheckout(request),
			).rejects.toBeInstanceOf(PaymentCapabilityMissing);
		}
		const router = paymentRouterOf({ card: without, pix: withIt });
		expect(router.has("subscriptionCheckout")).toBe(true);
		const { id } = await router.subscriptionCheckout(request);
		expect(withIt.completeCheckout(id).reference).toBe("account-1");
	});

	test("an answer without an id or a page is InvalidPaymentResponse (#557)", async () => {
		for (const answer of [
			undefined,
			{ id: "c1" },
			{ id: "", redirectUrl: "https://x.example/" },
			{ id: "c1", redirectUrl: "javascript:void(0)" },
		]) {
			const gateway = paymentGatewayOf({
				name: "answering",
				methods: [card],
				charge: () => Promise.reject(new Error("not here")),
				find: () => Promise.reject(new Error("not here")),
				capabilities: {
					subscriptionCheckout: async () => answer as SubscriptionCheckout,
				},
			});
			await expect(
				gateway.subscriptionCheckout(request),
			).rejects.toBeInstanceOf(InvalidPaymentResponse);
		}
	});
});
