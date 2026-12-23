import { describe, expect, test } from "bun:test";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	PaymentGatewayFailed,
} from "@afora/payments";
import { apiPix, stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import checkoutSession from "./fixtures/stripe/checkout-session.json";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

type Json = Record<string, unknown>;

const LIVE_KEY = "sk_live_fixture";
const session = { ...checkoutSession, payment_status: "paid" };

/** One event of each kind the adapter reads, with no mode. */
const EVENTS: readonly Json[] = [
	{
		id: "evt_paid",
		type: "checkout.session.completed",
		data: { object: session },
	},
	{
		id: "evt_failed",
		type: "checkout.session.async_payment_failed",
		data: { object: session },
	},
	{
		id: "evt_refunded",
		type: "refund.created",
		data: {
			object: {
				id: "re_1",
				status: "succeeded",
				amount: 500,
				currency: "brl",
				payment_intent: "pi_1",
			},
		},
	},
	{
		id: "evt_cancelled",
		type: "customer.subscription.deleted",
		data: { object: { id: "sub_1" } },
	},
];

const deliver = (event: Json, secretKey: string) =>
	stripe({ secretKey, webhookSecrets: STRIPE_WEBHOOK_SECRET }).verifyWebhook(
		stripeWebhookOf(JSON.stringify(event), {
			timestamp: Math.floor(Date.now() / 1000),
		}),
	);

describe("SEC-74: the mode of a Stripe event", () => {
	test("SEC-74: an event of the other mode than the key gives none", async () => {
		for (const event of EVENTS) {
			for (const [key, livemode] of [
				[STRIPE_TEST_KEY, false],
				[LIVE_KEY, true],
			] as const) {
				expect(await deliver({ ...event, livemode }, key)).toHaveLength(1);
				expect(await deliver({ ...event, livemode: !livemode }, key)).toEqual(
					[],
				);
			}
		}
	});

	test("SEC-74: a key or an event that does not say its mode filters nothing", async () => {
		for (const event of EVENTS) {
			for (const livemode of [true, false]) {
				expect(
					await deliver({ ...event, livemode }, "sk_other_fixture"),
				).toHaveLength(1);
			}
			expect(await deliver(event, LIVE_KEY)).toHaveLength(1);
		}
	});
});
