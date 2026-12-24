import { describe, expect, test } from "bun:test";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	type PaymentEvent,
	PaymentGatewayFailed,
	paymentRouterOf,
} from "@afora/payments";
import { apiPix, type StripeOptions, stripe } from "@afora/payments/std";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import checkoutSession from "./fixtures/stripe/checkout-session.json";
import invoiceFailed from "./fixtures/stripe/event-invoice-payment-failed.json";
import refundCreated from "./fixtures/stripe/event-refund-created.json";
import subscriptionCreated from "./fixtures/stripe/event-subscription-created.json";
import subscriptionDeleted from "./fixtures/stripe/event-subscription-deleted.json";
import subscriptionUpdated from "./fixtures/stripe/event-subscription-updated.json";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

type Json = Record<string, unknown>;

const LIVE_KEY = "sk_live_fixture";
const found = subscriptionUpdated.data.object;

const session = { ...checkoutSession, payment_status: "paid" };
/** One event of each kind the adapter reads, all of test mode. */
const EVENTS: readonly Json[] = [
	{
		id: "evt_paid",
		type: "checkout.session.completed",
		livemode: false,
		data: { object: session },
	},
	{
		id: "evt_failed",
		type: "checkout.session.async_payment_failed",
		livemode: false,
		data: { object: session },
	},
	refundCreated,
	subscriptionCreated,
	subscriptionUpdated,
	invoiceFailed,
	subscriptionDeleted,
];

/** The events the adapter gives for `event`, and the requests it made for them. */
async function deliver(
	event: Json,
	options: Partial<StripeOptions> = {},
	answer: unknown = found,
) {
	const requests: Headers[] = [];
	const gateway = stripe({
		secretKey: STRIPE_TEST_KEY,
		webhookSecrets: STRIPE_WEBHOOK_SECRET,
		fetch: async (_url, init) => {
			requests.push(new Headers(init?.headers));
			return Response.json(answer);
		},
		...options,
	});
	const events = await gateway.verifyWebhook(
		stripeWebhookOf(JSON.stringify(event), {
			timestamp: Math.floor(Date.now() / 1000),
		}),
	);
	return { events, requests };
}

describe("SEC-74: the origin of a Stripe event", () => {
	test("SEC-74: an event of the other mode than the key gives none, with no call", async () => {
		for (const event of EVENTS) {
			expect((await deliver(event)).events).toHaveLength(1);
			const live = { ...event, livemode: true };
			expect(
				(await deliver(live, { secretKey: LIVE_KEY })).events,
			).toHaveLength(1);
			for (const { events, requests } of [
				await deliver(event, { secretKey: LIVE_KEY }),
				await deliver(live),
			]) {
				expect(events).toEqual([]);
				expect(requests).toEqual([]);
			}
		}
	});

	test("SEC-74: a key that does not say its mode takes the events of both", async () => {
		for (const livemode of [true, false]) {
			const { events } = await deliver(
				{ ...subscriptionCreated, livemode },
				{ secretKey: "sk_other_fixture" },
			);
			expect(events).toHaveLength(1);
		}
	});

	test("SEC-74: an event that does not say its mode is given, whatever the key", async () => {
		for (const { livemode: _, ...event } of EVENTS) {
			const { events } = await deliver(event, { secretKey: LIVE_KEY });
			expect(events).toHaveLength(1);
		}
	});

	test("SEC-74: an event of a connected account gives none by default, with no call", async () => {
		for (const event of EVENTS) {
			for (const connectedAccounts of [undefined, false]) {
				const { events, requests } = await deliver(
					{ ...event, account: "acct_Fixture" },
					connectedAccounts === undefined ? {} : { connectedAccounts },
				);
				expect(events).toEqual([]);
				expect(requests).toEqual([]);
			}
		}
	});

	test("SEC-74: with connectedAccounts, every event names its account, and one of the platform none", async () => {
		for (const event of EVENTS) {
			const options = { connectedAccounts: true };
			const connected = await deliver(
				{ ...event, account: "acct_Fixture" },
				options,
			);
			expect(connected.events).toHaveLength(1);
			expect(connected.events[0]?.account).toBe("acct_Fixture");
			for (const headers of connected.requests) {
				expect(headers.get("stripe-account")).toBe("acct_Fixture");
			}
			const own = await deliver({ ...event, account: null }, options);
			expect(own.events).toHaveLength(1);
			expect(own.events[0]).not.toHaveProperty("account");
			expect(
				(
					await deliver(
						{ ...event, account: "acct_Fixture", livemode: true },
						options,
					)
				).events,
			).toEqual([]);
			// An account that cannot be named is not passed off as the platform's.
			expect(
				(await deliver({ ...event, account: "" }, options)).events,
			).toEqual([]);
		}
	});

	test("SEC-74: the in-memory gateway and a router keep the account of every event", async () => {
		const memory = memoryGateway();
		const router = paymentRouterOf({ card: memory });
		const { id } = await memory.subscribe("plan_1", "customer_1");
		const payment = {
			method: "card",
			paymentId: "pay_1",
			amount: { amount: 500, currency: "BRL" },
			account: "account_1",
		};
		const events: PaymentEvent[] = [
			{ type: "paid", id: "evt_1", ...payment },
			{ type: "failed", id: "evt_2", ...payment },
			{ type: "refunded", id: "evt_3", ...payment },
			...(
				[
					"subscription.started",
					"subscription.updated",
					"subscription.payment_failed",
					"subscription.cancelled",
				] as const
			).map((type) => ({ ...memory.raise(type, id), account: "account_1" })),
		];
		const request = await memory.webhookOf(events);
		expect(await memory.verifyWebhook(request)).toEqual(events);
		for (const route of [undefined, "card"]) {
			expect(
				await router.verifyWebhook(
					route === undefined ? request : { ...request, route },
				),
			).toEqual(events);
		}
	});

	test("SEC-74: connectedAccounts that is not a boolean is refused when declared", () => {
		expect(() =>
			stripe({ secretKey: STRIPE_TEST_KEY, connectedAccounts: "no" as never }),
		).toThrow(InvalidPaymentDeclaration);
	});
});

describe("SEC-75: a secret that cannot go in a header", () => {
	const errorOf = (declare: () => unknown) => {
		try {
			declare();
		} catch (error) {
			return error as InstanceType<typeof InvalidPaymentDeclaration>;
		}
		throw new Error("It was declared.");
	};
	const told = (error: Error & { details?: unknown }) =>
		`${error.message} ${error.stack} ${JSON.stringify(error.details)}`;
	const pixOf = (oauth: { clientId: string; clientSecret: string }) => ({
		baseUrl: "https://pix.example/api/v2",
		oauth,
		key: "key@pix.example",
	});

	test("SEC-75: the secretKey of stripe is refused when declared, without its value", () => {
		for (const wrong of ["\nEXTRA", "\r\nEXTRA", "\nEXTRA\n", "\0", "“"]) {
			const error = errorOf(() =>
				stripe({ secretKey: `sk_live_HIDDEN${wrong}` }),
			);
			expect(error).toBeInstanceOf(InvalidPaymentDeclaration);
			expect(told(error)).not.toContain("HIDDEN");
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
					(
						await deliver(
							{ ...event, livemode: false },
							{ secretKey: `${LIVE_KEY}${end}` },
						)
					).events,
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

	test("SEC-75: the credentials of apiPix are refused when declared, without their value", () => {
		for (const oauth of [
			{ clientId: "HIDDEN\n", clientSecret: "secret" },
			{ clientId: "client", clientSecret: "HIDDEN\r\nEXTRA" },
			{ clientId: "client", clientSecret: "HIDDEN\0" },
		]) {
			const error = errorOf(() => apiPix(pixOf(oauth)));
			expect(error).toBeInstanceOf(InvalidPaymentDeclaration);
			expect(told(error)).not.toContain("HIDDEN");
		}
	});

	test("SEC-75: a token of apiPix that cannot go in a header is not sent, nor told", async () => {
		let calls = 0;
		const gateway = apiPix({
			...pixOf({ clientId: "client", clientSecret: "secret" }),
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

describe("the return URLs of every page of a gateway", () => {
	const good = "https://shop.example/return";
	const hidden = [
		"http://localhost@shop.example/",
		"https://shop.example@other.example/",
		"https://:password@shop.example/",
		"myapp://user@checkout/done",
		"https://shop.example\\@other.example",
		"https:shop.example",
		"https:/shop.example",
		"https:///shop.example",
		"//shop.example",
		"https://shop.example/\n#",
		"https://shop.example/\x01",
		"javascript:alert(1)",
		"JavaScript://shop.example/%0Aalert(1)",
		"data:text/html,x",
	];
	const onlyCard = [
		"http://shop.example/",
		"http://192.168.0.10:3000/",
		"myapp://checkout/done",
		"com.example.app:/checkout",
	];
	const everywhere = [
		good,
		"http://localhost:3000/return",
		"http://127.0.0.1:3000/return",
		"http://[::1]:3000/return",
	];
	const amount = { amount: 500, currency: "BRL" };
	const checkout = { plan: "plan_1", reference: "account-1" };
	const pagesOf = (gateway: MemoryGateway) => ({
		checkout: (urls: { returnUrl: string; cancelUrl?: string }) =>
			gateway.subscriptionCheckout({ ...checkout, ...urls }),
		portal: ({ returnUrl }: { returnUrl: string }) =>
			gateway.customerPortal({ customer: "customer_1", returnUrl }),
		card: (urls: { returnUrl: string; cancelUrl?: string }) =>
			gateway.charge({ method: "card", amount, input: urls }),
	});

	test("one that hides where it goes is refused by all, before any call (#557)", async () => {
		const gateway = memoryGateway({ customers: ["customer_1"] });
		const { checkout, portal, card } = pagesOf(gateway);
		for (const url of hidden) {
			for (const call of [
				() => checkout({ returnUrl: url }),
				() => checkout({ returnUrl: good, cancelUrl: url }),
				() => portal({ returnUrl: url }),
				() => card({ returnUrl: url }),
				() => card({ returnUrl: good, cancelUrl: url }),
			]) {
				await expect(call()).rejects.toBeInstanceOf(InvalidPaymentRequest);
			}
		}
		// The URL property of the input of card trims the ends before the rule.
		await expect(checkout({ returnUrl: `${good}\n` })).rejects.toBeInstanceOf(
			InvalidPaymentRequest,
		);
		expect(gateway.calls()).toEqual([]);
	});

	test("http: of this machine is taken by all (#557)", async () => {
		const { checkout, portal, card } = pagesOf(
			memoryGateway({ customers: ["customer_1"] }),
		);
		for (const url of everywhere) {
			await checkout({ returnUrl: url, cancelUrl: url });
			await portal({ returnUrl: url });
			await card({ returnUrl: url, cancelUrl: url });
		}
	});

	test("card still takes other http: addresses and the scheme of an app (#557)", async () => {
		const { checkout, portal, card } = pagesOf(
			memoryGateway({ customers: ["customer_1"] }),
		);
		for (const url of onlyCard) {
			await card({ returnUrl: url, cancelUrl: url });
			await expect(checkout({ returnUrl: url })).rejects.toBeInstanceOf(
				InvalidPaymentRequest,
			);
			await expect(portal({ returnUrl: url })).rejects.toBeInstanceOf(
				InvalidPaymentRequest,
			);
		}
	});
});

describe("the subscription Stripe answers with", () => {
	test("is the one the failed invoice names, or the webhook fails (#559)", async () => {
		for (const answer of [
			{},
			{ ...found, id: "sub_other" },
			{ ...found, id: 7 },
		]) {
			await expect(deliver(invoiceFailed, {}, answer)).rejects.toBeInstanceOf(
				InvalidPaymentResponse,
			);
		}
	});

	test("has an id, whatever was called (#559)", async () => {
		const gateway = stripe({
			secretKey: STRIPE_TEST_KEY,
			fetch: async () => Response.json({}),
		});
		for (const call of [
			() => gateway.subscribe("price_1", "cus_1"),
			() => gateway.cancel("sub_1"),
			() => gateway.findSubscription("sub_1"),
		]) {
			await expect(call()).rejects.toBeInstanceOf(InvalidPaymentResponse);
		}
	});

	test("is cancelled when its first payment never came: incomplete_expired is final (#559)", async () => {
		const expired = structuredClone(subscriptionUpdated) as Json & {
			data: { object: Json; previous_attributes?: Json };
		};
		expired.data.object.status = "incomplete_expired";
		expired.data.previous_attributes = { status: "incomplete" };
		expect((await deliver(expired)).events).toMatchObject([
			{ type: "subscription.updated", subscription: { status: "cancelled" } },
		]);
	});
});
