import { describe, expect, test } from "bun:test";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
} from "@afora/payments";
import { apiPix, stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import refundCreated from "./fixtures/stripe/event-refund-created.json";
import {
	API_PIX_BASE,
	API_PIX_CLIENT,
	API_PIX_KEY,
	API_PIX_WEBHOOK_SECRET,
	apiPixServer,
	settleApiPix,
} from "./fixtures/api-pix-server";
import {
	STRIPE_TEST_KEY,
	STRIPE_WEBHOOK_SECRET,
	settleStripe,
	stripeServer,
	stripeWebhookOf,
} from "./fixtures/stripe-server";

const BRL = (amount: number) => ({ amount, currency: "BRL" });
const cardIntent = {
	method: "card" as const,
	amount: BRL(1000),
	input: { returnUrl: "https://shop.example/return" },
};
const now = () => Math.floor(Date.now() / 1000);

describe("the limits rest on the payment the gateway holds", () => {
	test("the same payment object refunded twice refunds no more than was captured (#316)", async () => {
		const gateway = memoryGateway();
		const charge = await gateway.charge(cardIntent);
		gateway.pay(charge.id);
		const paid = await gateway.find(charge.id);
		await gateway.refund(paid, { amount: BRL(1000) });
		await expect(
			gateway.refund(paid, { amount: BRL(1000) }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect((await gateway.find(charge.id)).refunded).toEqual(BRL(1000));
	});

	test("an edited payment object is refused: captured, refunded, currency, status (#316)", async () => {
		const gateway = memoryGateway();
		const charge = await gateway.charge(cardIntent);
		gateway.pay(charge.id);
		const paid = await gateway.find(charge.id);
		for (const edited of [
			{ ...paid, amount: BRL(1_000_000), captured: BRL(1_000_000) },
			{ ...paid, refunded: BRL(-5000) },
			{
				...paid,
				amount: { amount: 1000, currency: "USD" },
				captured: { amount: 1000, currency: "USD" },
				refunded: { amount: 0, currency: "USD" },
			},
		]) {
			await expect(gateway.refund(edited)).rejects.toBeInstanceOf(
				InvalidPaymentRequest,
			);
		}
		const authorized = { ...paid, status: "authorized" as const };
		await expect(gateway.capture(authorized)).rejects.toBeInstanceOf(
			InvalidPaymentRequest,
		);
		expect(gateway.calls().filter((call) => call !== "find")).toEqual([
			"charge",
		]);
	});

	test("two refunds at once of the whole amount: the memory gateway's own cap refuses the second (#316)", async () => {
		const memory = memoryGateway();
		const charge = await memory.charge(cardIntent);
		memory.pay(charge.id);
		const paid = await memory.find(charge.id);
		// Both read the payment before either is made: the checks of
		// paymentGatewayOf pass for both, and the gateway's own code refuses one.
		const results = await Promise.allSettled([
			memory.refund(paid, { amount: BRL(1000) }),
			memory.refund(paid, { amount: BRL(1000) }),
		]);
		expect(results.map((each) => each.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		const rejected = results.find((each) => each.status === "rejected");
		expect(
			(rejected as PromiseRejectedResult).reason instanceof
				InvalidPaymentRequest,
		).toBe(true);
		expect(memory.calls().filter((call) => call === "refund")).toEqual([
			"refund",
			"refund",
		]);
		expect((await memory.find(charge.id)).refunded).toEqual(BRL(1000));
	});

	test("apiPix refunds by the endToEndId the gateway holds, not the one given (#316)", async () => {
		const server = apiPixServer();
		const gateway = apiPix({
			baseUrl: API_PIX_BASE,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: server.fetch,
		});
		const charge = await gateway.charge({ method: "pix", amount: BRL(1000) });
		settleApiPix(charge.id);
		const paid = await gateway.find(charge.id);
		await expect(
			gateway.refund({
				...paid,
				endToEndId: "E99999999202612101200zzzzzzzzzzz",
			}),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(
			server.requests.filter((each) => each.path.includes("/devolucao/")),
		).toEqual([]);
		const refund = await gateway.refund(paid, { amount: BRL(400) });
		expect(refund.amount).toEqual(BRL(400));
		expect(
			server.requests.filter((each) => each.path.includes("/devolucao/"))[0]
				?.path,
		).toStartWith(`/pix/${paid.endToEndId}/devolucao/`);
	});
});

describe("the refund id rule of Pix is Pix's", () => {
	test("a card refund takes an id of the application's own form; a Pix one 1 to 35 alphanumerics (#316)", async () => {
		const gateway = memoryGateway();
		const card = await gateway.charge(cardIntent);
		gateway.pay(card.id);
		const refund = await gateway.refund(await gateway.find(card.id), {
			amount: BRL(100),
			id: "order-42_refund-1",
		});
		expect(refund.id).toBe("order-42_refund-1");

		const pix = await gateway.charge({ method: "pix", amount: BRL(1000) });
		gateway.pay(pix.id);
		await expect(
			gateway.refund(await gateway.find(pix.id), {
				amount: BRL(100),
				id: "order-42_refund-1",
			}),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
	});
});

describe("Stripe amounts in Stripe's own form", () => {
	const formOf = (body: string) => new URLSearchParams(body);

	test("ISK and UGX go as a multiple of 100, MGA in whole units, and come back in ISO minor units (#316)", async () => {
		for (const [currency, amount, sent] of [
			["ISK", 500, "50000"],
			["UGX", 5000, "500000"],
			["MGA", 1000, "10"],
			["JPY", 500, "500"],
			["BRL", 1990, "1990"],
			["KWD", 1250, "1250"],
		] as const) {
			const server = stripeServer();
			const gateway = stripe({
				secretKey: STRIPE_TEST_KEY,
				fetch: server.fetch,
			});
			const charge = await gateway.charge({
				...cardIntent,
				amount: { amount, currency },
			});
			expect(
				formOf(server.requests[0]?.body ?? "").get(
					"line_items[0][price_data][unit_amount]",
				),
			).toBe(sent);
			settleStripe(charge.id);
			const paid = await gateway.find(charge.id);
			expect(paid.amount).toEqual({ amount, currency });
			expect(paid.captured).toEqual({ amount, currency });
		}
	});

	test("an amount with no exact form at Stripe is refused before any call (#316)", async () => {
		for (const amount of [
			{ amount: 1050, currency: "MGA" }, // 10.50 MGA: Stripe takes whole ariary
			{ amount: 1255, currency: "KWD" }, // a last digit that is not 0
			{ amount: 1000, currency: "IQD" }, // three decimals, no known form at Stripe
		]) {
			const server = stripeServer();
			const gateway = stripe({
				secretKey: STRIPE_TEST_KEY,
				fetch: server.fetch,
			});
			await expect(
				gateway.charge({ ...cardIntent, amount }),
			).rejects.toBeInstanceOf(InvalidPaymentRequest);
			expect(server.requests).toEqual([]);
		}
	});

	test("an ISK amount from Stripe that is not a multiple of 100 is refused (#316)", async () => {
		const gateway = stripe({
			secretKey: STRIPE_TEST_KEY,
			webhookSecrets: [STRIPE_WEBHOOK_SECRET],
		});
		const body = JSON.stringify({
			...refundCreated,
			data: {
				object: { ...refundCreated.data.object, amount: 550, currency: "isk" },
			},
		});
		await expect(
			gateway.verifyWebhook(stripeWebhookOf(body, { timestamp: now() })),
		).rejects.toBeInstanceOf(InvalidPaymentResponse);
	});
});

describe("Stripe refund events by status", () => {
	const gateway = stripe({
		secretKey: STRIPE_TEST_KEY,
		webhookSecrets: [STRIPE_WEBHOOK_SECRET],
	});
	const eventOf = (type: string, status: string) =>
		JSON.stringify({
			...refundCreated,
			type,
			data: { object: { ...refundCreated.data.object, status } },
		});

	test("a pending, failed or canceled refund is not a refunded event (#316)", async () => {
		for (const status of ["pending", "requires_action", "failed", "canceled"]) {
			for (const type of ["refund.created", "refund.updated"]) {
				expect(
					await gateway.verifyWebhook(
						stripeWebhookOf(eventOf(type, status), { timestamp: now() }),
					),
				).toEqual([]);
			}
		}
	});

	test("a succeeded refund, created or updated, is a refunded event (#316)", async () => {
		for (const type of ["refund.created", "refund.updated"]) {
			const events = await gateway.verifyWebhook(
				stripeWebhookOf(eventOf(type, "succeeded"), { timestamp: now() }),
			);
			expect(events.map((each) => each.type)).toEqual(["refunded"]);
		}
	});
});

describe("webhook options are checked when the adapter is made", () => {
	test("stripe refuses a tolerance that is not a whole number of seconds, 0 or more, and empty secrets (#316)", () => {
		for (const tolerance of [-1, 1.5, Number.NaN, "300"]) {
			expect(() =>
				stripe({
					secretKey: STRIPE_TEST_KEY,
					webhookSecrets: [STRIPE_WEBHOOK_SECRET],
					tolerance: tolerance as number,
				}),
			).toThrow(InvalidPaymentDeclaration);
		}
		expect(() =>
			stripe({ secretKey: STRIPE_TEST_KEY, webhookSecrets: [""] }),
		).toThrow(InvalidPaymentDeclaration);
		expect(() =>
			stripe({ secretKey: STRIPE_TEST_KEY, webhookSecrets: [] }),
		).toThrow(InvalidPaymentDeclaration);
		expect(
			stripe({
				secretKey: STRIPE_TEST_KEY,
				webhookSecrets: STRIPE_WEBHOOK_SECRET,
				tolerance: 0,
			}).has("verifyWebhook"),
		).toBe(true);
	});

	test("apiPix refuses a misspelled scheme, a missing header, a bad tolerance and unknown keys (#316)", () => {
		const made = (webhook: unknown) => () =>
			apiPix({
				baseUrl: API_PIX_BASE,
				oauth: API_PIX_CLIENT,
				key: API_PIX_KEY,
				webhook: webhook as never,
			});
		for (const webhook of [
			{ scheme: "hmac-sha265", header: "x-sig", secrets: ["s"] },
			{ scheme: "hmac-sha256", secrets: ["s"] },
			{ scheme: "standard-webhooks", tolerance: -10, secrets: ["s"] },
			{
				scheme: "hmac-sha256",
				header: "x-sig",
				tolerance: 300,
				secrets: ["s"],
			},
			{ scheme: "hmac-sha256", header: "x-sig", secrets: [] },
			{ scheme: "hmac-sha256", header: "x-sig", secrets: ["s"], extra: true },
		]) {
			expect(made(webhook)).toThrow(InvalidPaymentDeclaration);
		}
		expect(
			made({
				scheme: "hmac-sha256",
				header: "x-webhook-signature",
				secrets: [API_PIX_WEBHOOK_SECRET],
			})(),
		).toBeDefined();
	});
});
