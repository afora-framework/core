import { describe, expect, it, test } from "bun:test";
import { InvalidWebhookSignature } from "@afora/core";
import {
	InvalidPaymentDeclaration,
	PaymentCapabilityMissing,
	PaymentMethodNotSupported,
	paymentRouterOf,
} from "@afora/payments";
import { apiPix, stripe } from "@afora/payments/std";
import {
	type MemoryGateway,
	memoryGateway,
	paymentGatewayContract,
} from "@afora/payments/testing";
import {
	API_PIX_BASE,
	API_PIX_CLIENT,
	API_PIX_KEY,
	apiPixServer,
} from "./fixtures/api-pix-server";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	stripeEventOf,
	stripeServer,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

const BRL = (amount: number) => ({ amount, currency: "BRL" });

function routed() {
	const cardServer = stripeServer();
	const pixServer = apiPixServer();
	const router = paymentRouterOf({
		card: stripe({
			secretKey: STRIPE_TEST_KEY,
			webhookSecrets: [STRIPE_WEBHOOK_SECRET],
			fetch: cardServer.fetch,
		}),
		pix: apiPix({
			baseUrl: API_PIX_BASE,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: pixServer.fetch,
		}),
	});
	return { router, cardServer, pixServer };
}

describe("paymentRouterOf", () => {
	test("sends each method to its gateway (#316)", async () => {
		const { router, cardServer, pixServer } = routed();
		const card = await router.charge({
			method: "card",
			amount: BRL(1990),
			input: { returnUrl: "https://shop.example/return" },
		});
		expect(card.instructions.redirectUrl).toStartWith(
			"https://checkout.stripe.com/",
		);
		expect(cardServer.requests.map((each) => each.path)).toEqual([
			"/v1/checkout/sessions",
		]);
		expect(pixServer.requests).toEqual([]);

		const pix = await router.charge({ method: "pix", amount: BRL(990) });
		expect(pix.instructions.txid).toBe(pix.id);
		expect(pixServer.requests.map((each) => each.path)).toEqual([
			"/oauth/token",
			`/cob/${pix.id}`,
		]);
		expect(cardServer.requests.length).toBe(1);

		expect((await router.find(pix.id)).method).toBe("pix");
		expect((await router.find(card.id)).method).toBe("card");
		expect(router.methods).toEqual(["card", "pix"]);
		expect(router.capabilities).toEqual([
			"capture",
			"refund",
			"subscribe",
			"cancel",
			"findSubscription",
			"subscriptionCheckout",
			"customerPortal",
			"changeSubscription",
			"verifyWebhook",
		]);
	});

	test("a method with no gateway throws (#316)", async () => {
		const router = paymentRouterOf({
			card: memoryGateway({ methods: ["card"] }),
		});
		await expect(
			router.charge({ method: "pix", amount: BRL(990) } as never),
		).rejects.toBeInstanceOf(PaymentMethodNotSupported);
		await expect(
			router.refund({
				id: "x",
				method: "boleto",
				status: "paid",
				amount: BRL(1),
				captured: BRL(1),
				refunded: BRL(0),
			}),
		).rejects.toBeInstanceOf(PaymentMethodNotSupported);
	});

	test("a route whose gateway does not take its method is refused at declaration (#316)", () => {
		expect(() =>
			paymentRouterOf({ pix: memoryGateway({ methods: ["card"] }) }),
		).toThrow(InvalidPaymentDeclaration);
		expect(() => paymentRouterOf({})).toThrow(InvalidPaymentDeclaration);
	});

	test("each webhook goes to the gateway of its route (#316)", async () => {
		const { router } = routed();
		const timestamp = Math.floor(Date.now() / 1000);
		const body = stripeEventOf({
			type: "paid",
			id: "1",
			method: "card",
			paymentId: "cs_test_route",
			amount: BRL(1990),
		});
		const events = await router.verifyWebhook({
			...stripeWebhookOf(body, { timestamp }),
			route: "card",
		});
		expect(events).toEqual([
			{
				type: "paid",
				id: "evt_1",
				method: "card",
				paymentId: "cs_test_route",
				amount: BRL(1990),
			},
		]);
		// Without a route, each gateway that verifies webhooks is tried.
		expect(
			await router.verifyWebhook(stripeWebhookOf(body, { timestamp })),
		).toEqual(events);
		// The Pix route has no webhook declared: the card signature is not its own.
		await expect(
			router.verifyWebhook({
				...stripeWebhookOf(body, { timestamp, secret: "whsec_other" }),
			}),
		).rejects.toBeInstanceOf(InvalidWebhookSignature);
	});
});

/**
 * Card on a gateway that captures and refunds, Pix on one with no capability:
 * the router declares refund (one route has it), and is held per method.
 */
const routes = new WeakMap<object, Record<string, MemoryGateway>>();
const made: MemoryGateway[] = [];
/** The kit gives settle a watched proxy of the router: the payment is found by id. */
function settleMixed(id: string) {
	for (const gateway of made) {
		try {
			return gateway.pay(id);
		} catch {}
	}
	throw new Error(`no memory gateway holds ${id}`);
}
function mixed() {
	const card = memoryGateway({
		methods: ["card"],
		capabilities: ["capture", "refund"],
	});
	const pixOnly = memoryGateway({ methods: ["pix"], capabilities: [] });
	const router = paymentRouterOf({ card, pix: pixOnly });
	routes.set(router, { card, pix: pixOnly });
	made.push(card, pixOnly);
	return router;
}

paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "a router of card with capture and pix without",
		create: mixed,
		settle: (_router, payment) => settleMixed(payment.id),
	},
);

describe("paymentRouterOf, capabilities per method", () => {
	test("goes to the route of the payment's method, which may lack the capability (#316)", async () => {
		const router = mixed();
		const gateways = routes.get(router) as Record<string, MemoryGateway>;
		expect(router.has("refund")).toBe(true);
		expect(router.has("refund", "card")).toBe(true);
		expect(router.has("refund", "pix")).toBe(false);
		expect(router.has("capture", "card")).toBe(true);
		expect(router.has("capture", "pix")).toBe(false);

		const card = await router.charge({
			method: "card",
			amount: BRL(1990),
			input: { returnUrl: "https://shop.example/return", capture: "manual" },
		});
		gateways.card?.pay(card.id);
		const captured = await router.capture(await router.find(card.id));
		expect(captured.status).toBe("paid");

		const pix = await router.charge({ method: "pix", amount: BRL(1990) });
		gateways.pix?.pay(pix.id);
		const paid = await router.find(pix.id);
		await expect(router.refund(paid)).rejects.toBeInstanceOf(
			PaymentCapabilityMissing,
		);
		expect(gateways.pix?.calls()).toEqual(["charge", "find"]);
	});
});
