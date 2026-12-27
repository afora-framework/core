import { describe, expect, it } from "bun:test";
import { stripe } from "@afora/payments/std";
import { paymentGatewayContract } from "@afora/payments/testing";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	settleStripe,
	stripeEventOf,
	stripeServer,
	stripeWebhookOf,
	subscribeStripe,
} from "./fixtures/stripe-server";

// The Stripe adapter over a server in memory that answers in the shape of
// Stripe's API reference: the same kit as every other gateway.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "stripe over fixtures",
		create: () =>
			stripe({
				secretKey: STRIPE_TEST_KEY,
				webhookSecrets: [STRIPE_WEBHOOK_SECRET],
				fetch: stripeServer().fetch,
			}),
		settle: (_gateway, payment) => settleStripe(payment.id),
		webhook: {
			request: (_gateway, { event, timestamp, valid }) =>
				stripeWebhookOf(stripeEventOf(event), {
					timestamp,
					...(valid ? {} : { secret: "whsec_not_the_secret" }),
				}),
		},
		completeCheckout: (_gateway, { id }) => subscribeStripe(id),
		subscription: { plan: "price_Fixture", customer: "cus_Fixture" },
		unknownId: "cs_test_missing",
	},
);
