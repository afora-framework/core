import { describe, expect, test } from "bun:test";
import {
	InvalidPaymentDeclaration,
	PaymentGatewayFailed,
} from "@afora/payments";
import { apiPix, stripe } from "@afora/payments/std";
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

describe("SEC-75: a secret that cannot go in a header", () => {
	const told = (error: Error & { details?: unknown }) =>
		`${error.message} ${error.stack} ${JSON.stringify(error.details)}`;

	test("SEC-75: the secretKey of stripe is refused when declared, without its value", () => {
		for (const wrong of ["\nEXTRA", "\r\nEXTRA", "\nEXTRA\n", "\0", "“"]) {
			let error: unknown;
			try {
				stripe({ secretKey: `sk_live_HIDDEN${wrong}` });
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(InvalidPaymentDeclaration);
			expect(told(error as Error)).not.toContain("HIDDEN");
		}
	});

	test("SEC-75: white space at the end of a secret, which fetch trims, is taken", async () => {
		for (const end of ["", "\n", "\r\n", " \t\n"]) {
			const sent: (string | null)[] = [];
			const gateway = stripe({
				secretKey: `${LIVE_KEY}${end}`,
				webhookSecrets: STRIPE_WEBHOOK_SECRET,
				fetch: async (_url, init) => {
					sent.push(new Headers(init?.headers).get("authorization"));
					return Response.json({ id: "sub_1", customer: "cus_1" });
				},
			});
			await gateway.cancel("sub_1");
			expect(sent).toEqual([`Bearer ${LIVE_KEY}`]);
			for (const event of EVENTS) {
				expect(
					await deliver({ ...event, livemode: false }, `${LIVE_KEY}${end}`),
				).toEqual([]);
			}

			const tokens: (string | null)[] = [];
			const pix = apiPix({
				baseUrl: "https://pix.example/api/v2",
				oauth: { clientId: "client", clientSecret: "secret" },
				key: "key@pix.example",
				fetch: async (url, init) => {
					if (url.endsWith("/oauth/token")) {
						return Response.json({ access_token: `token${end}` });
					}
					tokens.push(new Headers(init?.headers).get("authorization"));
					return new Response("{}", { status: 404 });
				},
			});
			await pix.find("a".repeat(26)).catch(() => {});
			expect(new Set(tokens)).toEqual(new Set(["Bearer token"]));
		}
	});

	test("SEC-75: a token of apiPix that cannot go in a header is not sent, nor told", async () => {
		let calls = 0;
		const gateway = apiPix({
			baseUrl: "https://pix.example/api/v2",
			oauth: { clientId: "client", clientSecret: "secret" },
			key: "key@pix.example",
			fetch: async () => {
				calls += 1;
				return Response.json({ access_token: "HIDDEN\nEXTRA" });
			},
		});
		const error = await gateway.find("a".repeat(26)).catch((caught) => caught);
		expect(error).toBeInstanceOf(PaymentGatewayFailed);
		expect(told(error)).not.toContain("HIDDEN");
		expect(calls).toBe(1);
	});
});

describe("a Stripe subscription whose first payment never came", () => {
	test("is cancelled: incomplete_expired is final", async () => {
		const gateway = stripe({
			secretKey: STRIPE_TEST_KEY,
			fetch: async () =>
				Response.json({
					id: "sub_1",
					customer: "cus_1",
					status: "incomplete_expired",
				}),
		});
		expect((await gateway.cancel("sub_1")).status).toBe("cancelled");
	});
});
