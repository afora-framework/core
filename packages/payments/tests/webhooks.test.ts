import { describe, expect, test } from "bun:test";
import { InvalidWebhookSignature } from "@afora/core";
import { stripe } from "@afora/payments/std";
import refundCreated from "./fixtures/stripe/event-refund-created.json";
import subscriptionDeleted from "./fixtures/stripe/event-subscription-deleted.json";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

const gateway = stripe({
	secretKey: STRIPE_TEST_KEY,
	webhookSecrets: [STRIPE_WEBHOOK_SECRET],
});
const body = JSON.stringify(refundCreated);
const now = () => Math.floor(Date.now() / 1000);

describe("the Stripe adapter verifies webhooks with verifyWebhook of @afora/core/adapters", () => {
	test("a good signature gives the event (#316)", async () => {
		expect(
			await gateway.verifyWebhook(stripeWebhookOf(body, { timestamp: now() })),
		).toEqual([
			{
				type: "refunded",
				id: "evt_refund_fixture",
				method: "card",
				paymentId: "cs_test_a1b2c3",
				amount: { amount: 500, currency: "BRL" },
				refundId: "re_3Fixture",
			},
		]);
		expect(
			await gateway.verifyWebhook(
				stripeWebhookOf(JSON.stringify(subscriptionDeleted), {
					timestamp: now(),
				}),
			),
		).toEqual([
			{
				type: "subscription.cancelled",
				id: "evt_sub_deleted_fixture",
				method: "card",
				subscriptionId: "sub_1Fixture",
			},
		]);
	});

	test("a bad signature throws InvalidWebhookSignature (#316)", async () => {
		const request = stripeWebhookOf(body, {
			timestamp: now(),
			secret: "whsec_wrong",
		});
		await expect(gateway.verifyWebhook(request)).rejects.toBeInstanceOf(
			InvalidWebhookSignature,
		);
	});

	test("a stale timestamp throws InvalidWebhookSignature (#316)", async () => {
		const request = stripeWebhookOf(body, { timestamp: now() - 301 });
		const error = await gateway
			.verifyWebhook(request)
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(InvalidWebhookSignature);
		expect(error.details.reason).toBe("expired");
	});

	test("a modified body throws InvalidWebhookSignature (#316)", async () => {
		const request = stripeWebhookOf(body, { timestamp: now() });
		const changed = new TextEncoder().encode(body.replace(":500,", ":50000,"));
		await expect(
			gateway.verifyWebhook({ header: request.header, body: changed }),
		).rejects.toBeInstanceOf(InvalidWebhookSignature);
	});

	test("without webhook secrets, verifyWebhook is not declared (#316)", () => {
		expect(stripe({ secretKey: STRIPE_TEST_KEY }).has("verifyWebhook")).toBe(
			false,
		);
	});
});
