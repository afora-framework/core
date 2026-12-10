import { describe, expect, test } from "bun:test";
import { blueprintOf, useCaseOf } from "@afora/core";
import { Payments } from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";

/** A checkout: charge by the method the buyer chose, then read the payment back. */
class Checkout extends useCaseOf({
	name: "Checkout",
	blueprint: blueprintOf((ctx) => ({
		order: ctx.string,
		method: ctx.enumOf(["card", "pix"]),
		cents: ctx.integer,
	})),
	response: blueprintOf((ctx) => ({ paymentId: ctx.string, pay: ctx.string })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const { order, method, cents } = this.input;
		const amount = { amount: cents, currency: "BRL" };
		if (method === "card") {
			const charge = await payments.charge({
				method: "card",
				amount,
				reference: order,
				input: { returnUrl: `https://shop.example/orders/${order}` },
			});
			return { paymentId: charge.id, pay: charge.instructions.redirectUrl };
		}
		const charge = await payments.charge({
			method: "pix",
			amount,
			reference: order,
		});
		return { paymentId: charge.id, pay: charge.instructions.brCode };
	}
}

describe("a use case with the memory gateway", () => {
	test("execute({ payments: memoryGateway() }) runs the card flow with no network (#316)", async () => {
		const payments = memoryGateway();
		const realFetch = globalThis.fetch;
		globalThis.fetch = (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch;
		try {
			const { paymentId, pay } = await new Checkout({
				order: "o-1",
				method: "card",
				cents: 1990,
			}).execute({
				payments,
			});
			expect(pay).toStartWith("https://pay.memory.example/");
			payments.pay(paymentId);
			const paid = await payments.find(paymentId);
			expect(paid.status).toBe("paid");
			const refund = await payments.refund(paid, {
				amount: { amount: 990, currency: "BRL" },
			});
			expect(refund.status).toBe("succeeded");
			const events = await payments.verifyWebhook(
				await payments.webhookOf([
					{
						type: "paid",
						id: "e1",
						method: "card",
						paymentId,
						amount: paid.amount,
					},
				]),
			);
			expect(events[0]?.method).toBe("card");
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	test("execute({ payments: memoryGateway() }) runs the pix flow with no network (#316)", async () => {
		const payments = memoryGateway();
		const realFetch = globalThis.fetch;
		globalThis.fetch = (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch;
		try {
			const { paymentId, pay } = await new Checkout({
				order: "o-2",
				method: "pix",
				cents: 990,
			}).execute({
				payments,
			});
			expect(pay).toStartWith("000201");
			const paid = payments.pay(paymentId);
			expect(paid.endToEndId).toMatch(/^E\d{20}[a-zA-Z0-9]{11}$/);
			const refund = await payments.refund(paid);
			expect(refund.amount).toEqual({ amount: 990, currency: "BRL" });
			expect((await payments.find(paymentId)).status).toBe("refunded");
			// The refund reads the payment again before it is made.
			expect(payments.calls()).toEqual(["charge", "find", "refund", "find"]);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});
