import { expect, test } from "bun:test";
import { InvalidPaymentRequest, PaymentNotFound } from "@afora/payments";
import { stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import { STRIPE_TEST_KEY, stripeServer } from "./fixtures/stripe-server";

const made = () => {
	const server = stripeServer();
	return {
		server,
		gateway: stripe({ secretKey: STRIPE_TEST_KEY, fetch: server.fetch }),
	};
};

test("Stripe changes the price of the one item, and refuses a change it cannot charge (#658)", async () => {
	const { server, gateway } = made();
	const { id } = await gateway.subscribe("price_small", "cus_1");
	const changed = await gateway.changeSubscription(id, "price_large");
	expect(changed).toMatchObject({ id, plan: "price_large", customer: "cus_1" });
	const { method, path, body } = server.requests.at(-1) as {
		method: string;
		path: string;
		body: string;
	};
	expect([method, path]).toEqual(["POST", `/v1/subscriptions/${id}`]);
	const form = new URLSearchParams(body);
	expect(form.get("items[0][price]")).toBe("price_large");
	expect(form.get("items[0][id]")).toStartWith("si_");
	expect(form.get("payment_behavior")).toBe("error_if_incomplete");
});

test("a price Stripe does not have, and a subscription it does not have, are not found (#658)", async () => {
	const { gateway } = made();
	const { id } = await gateway.subscribe("price_small", "cus_1");
	expect(gateway.changeSubscription(id, "price_missing")).rejects.toThrow(
		PaymentNotFound,
	);
	expect(gateway.changeSubscription("sub_none", "price_1")).rejects.toThrow(
		PaymentNotFound,
	);
	expect((await gateway.findSubscription(id)).plan).toBe("price_small");
});

test("changeSubscription without its ids makes no call, and a cancelled one does not change (#658)", async () => {
	const gateway = memoryGateway();
	expect(gateway.changeSubscription("", "plan")).rejects.toThrow(
		InvalidPaymentRequest,
	);
	expect(gateway.changeSubscription("sub", "")).rejects.toThrow(
		InvalidPaymentRequest,
	);
	expect(gateway.calls()).toEqual([]);
	const { id } = await gateway.subscribe("small", "customer");
	await gateway.cancel(id);
	expect(gateway.changeSubscription(id, "large")).rejects.toThrow(
		InvalidPaymentRequest,
	);
});
