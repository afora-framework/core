import { describe, expect, it, test } from "bun:test";
import { stripe } from "@afora/payments/std";
import { paymentGatewayContract } from "@afora/payments/testing";
import { stripeEventOf, stripeWebhookOf } from "./fixtures/stripe-server";

/**
 * The kit against Stripe's test mode, run only with STRIPE_SECRET_KEY set to
 * a test key (`sk_test_...`); skipped without it. A live key is refused, so
 * this file never touches real money. The webhook cases sign locally with a
 * secret of the test; settling a payment needs a payer, so those cases are
 * not run here.
 */
const key = process.env.STRIPE_SECRET_KEY ?? "";
const LOCAL_WEBHOOK_SECRET = "whsec_live_test_local";

test("the live test refuses a live key (#316)", () => {
	expect(key.startsWith("sk_live_") || key.startsWith("rk_live_")).toBe(false);
});

// The live job runs only when the secret is set: a key the kit would skip
// fails it there.
test("the live job runs the kit (#671)", () => {
	if (process.env.GITHUB_JOB === "live-stripe") {
		expect(key.startsWith("sk_test_")).toBe(true);
	}
});

if (key.startsWith("sk_test_")) {
	paymentGatewayContract(
		{ describe, it, expect },
		{
			name: "stripe test mode",
			create: () =>
				stripe({ secretKey: key, webhookSecrets: [LOCAL_WEBHOOK_SECRET] }),
			webhook: {
				request: (_gateway, { event, timestamp, valid }) =>
					stripeWebhookOf(stripeEventOf(event), {
						timestamp,
						secret: valid ? LOCAL_WEBHOOK_SECRET : "whsec_wrong",
					}),
			},
			// Settling needs a payer and a subscription a price: not here.
			unexercised: [
				"capture",
				"refund",
				"subscribe",
				"cancel",
				"findSubscription",
				"subscriptionCheckout",
				"customerPortal",
			],
			unknownId: "cs_test_afora_unknown",
		},
	);
} else {
	test.skip("stripe test mode: set STRIPE_SECRET_KEY to an sk_test_ key to run the kit (#316)", () => {});
}
