import { describe, expect, test } from "bun:test";
import {
	InvalidBrCode,
	InvalidPaymentRequest,
	readBrCode,
} from "@afora/payments";
import { apiPix, stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import {
	API_PIX_BASE,
	API_PIX_CLIENT,
	API_PIX_KEY,
	apiPixServer,
	settleApiPix,
} from "./fixtures/api-pix-server";
import {
	STRIPE_TEST_KEY,
	settleStripe,
	stripeServer,
} from "./fixtures/stripe-server";

const BRL = (amount: number) => ({ amount, currency: "BRL" });
const cardIntent = {
	method: "card" as const,
	amount: BRL(1990),
	input: { returnUrl: "https://shop.example/return" },
};

describe("refused before any call", () => {
	test("a refund above the captured amount is refused before any call (#316)", async () => {
		const server = stripeServer();
		const gateway = stripe({ secretKey: STRIPE_TEST_KEY, fetch: server.fetch });
		const charge = await gateway.charge(cardIntent);
		settleStripe(charge.id);
		const paid = await gateway.find(charge.id);
		const before = server.requests.length;
		await expect(
			gateway.refund(paid, { amount: BRL(1991) }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(server.requests.length).toBe(before);
	});

	test("a refund in another currency is refused before any call (#316)", async () => {
		const server = stripeServer();
		const gateway = stripe({ secretKey: STRIPE_TEST_KEY, fetch: server.fetch });
		const charge = await gateway.charge(cardIntent);
		settleStripe(charge.id);
		const paid = await gateway.find(charge.id);
		const before = server.requests.length;
		await expect(
			gateway.refund(paid, { amount: { amount: 100, currency: "USD" } }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(server.requests.length).toBe(before);
	});

	test("a second refund above what is left after the first is refused (#316)", async () => {
		const gateway = memoryGateway();
		const charge = await gateway.charge(cardIntent);
		gateway.pay(charge.id);
		await gateway.refund(await gateway.find(charge.id), { amount: BRL(1500) });
		const calls = gateway.calls().length;
		await expect(
			gateway.refund(await gateway.find(charge.id), { amount: BRL(491) }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(gateway.calls().length).toBe(calls + 1); // the find, not a refund
	});

	test("Pix in a currency other than BRL is refused before any call (#316)", async () => {
		const server = apiPixServer();
		const gateway = apiPix({
			baseUrl: API_PIX_BASE,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: server.fetch,
		});
		await expect(
			gateway.charge({
				method: "pix",
				amount: { amount: 1990, currency: "USD" },
			}),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(server.requests).toEqual([]);
	});

	test("a Pix refund in another currency, or above what was paid, is refused before any call (#316)", async () => {
		const server = apiPixServer();
		const gateway = apiPix({
			baseUrl: API_PIX_BASE,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: server.fetch,
		});
		const charge = await gateway.charge({ method: "pix", amount: BRL(1990) });
		settleApiPix(charge.id);
		const paid = await gateway.find(charge.id);
		const before = server.requests.length;
		await expect(
			gateway.refund(paid, { amount: BRL(1991) }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		await expect(
			gateway.refund(paid, { amount: { amount: 1, currency: "USD" } }),
		).rejects.toBeInstanceOf(InvalidPaymentRequest);
		expect(server.requests.length).toBe(before);
		const refund = await gateway.refund(paid, {
			amount: BRL(990),
			id: "devolucao0001",
		});
		expect(refund).toMatchObject({
			id: "devolucao0001",
			amount: BRL(990),
			status: "succeeded",
		});
		expect(server.requests.at(-1)?.path).toBe(
			`/pix/${paid.endToEndId}/devolucao/devolucao0001`,
		);
	});

	test("a BR Code with a bad CRC is refused (#316)", () => {
		const good =
			"00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";
		expect(readBrCode(good).key).toBe("123e4567-e12b-12d1-a456-426655440000");
		expect(() => readBrCode(`${good.slice(0, -4)}1D3E`)).toThrow(InvalidBrCode);
		expect(() => readBrCode(good.replace("Fulano", "Fulana"))).toThrow(
			InvalidBrCode,
		);
	});

	test("a BR Code with a bad CRC from the provider never reaches the payer (#316)", async () => {
		const server = apiPixServer({ badCrc: true });
		const gateway = apiPix({
			baseUrl: API_PIX_BASE,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: server.fetch,
		});
		await expect(
			gateway.charge({ method: "pix", amount: BRL(1990) }),
		).rejects.toBeInstanceOf(InvalidBrCode);
	});
});
