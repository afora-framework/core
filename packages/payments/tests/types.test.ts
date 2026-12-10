import { describe, expect, test } from "bun:test";
import { blueprintOf, useCaseOf } from "@afora/core";
import {
	card,
	type PaymentGateway,
	paymentGatewayOf,
	paymentMethodOf,
	paymentRouterOf,
	paymentsOf,
	pix,
} from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";

/** A method of a third-party package, with a required input field. */
const boleto = paymentMethodOf({
	name: "boleto",
	input: blueprintOf((ctx) => ({ taxId: ctx.string })),
	instructions: blueprintOf((ctx) => ({ line: ctx.string })),
	currencies: ["BRL"],
});

const boletoGateway = paymentGatewayOf({
	name: "boletoBank",
	methods: [boleto],
	charge: async () => ({
		id: "b1",
		status: "pending",
		instructions: { line: "0001" },
	}),
	find: async (id) => ({
		id,
		method: "boleto",
		status: "pending",
		amount: { amount: 1000, currency: "BRL" },
		captured: { amount: 0, currency: "BRL" },
		refunded: { amount: 0, currency: "BRL" },
	}),
});

const Payments = paymentsOf(card, pix, boleto);

class PayByBoleto extends useCaseOf({
	name: "PayByBoleto",
	blueprint: blueprintOf((ctx) => ({ taxId: ctx.string })),
	response: blueprintOf((ctx) => ({ line: ctx.string })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const charge = await payments.charge({
			method: "boleto",
			amount: { amount: 1000, currency: "BRL" },
			input: { taxId: this.input.taxId },
		});
		return { line: charge.instructions.line };
	}
}

describe("types", () => {
	test("a router with a third-party method binds to paymentsOf(card, pix, boleto) (#316)", async () => {
		const router = paymentRouterOf({
			card: memoryGateway(),
			pix: memoryGateway(),
			boleto: boletoGateway,
		});
		const { line } = await new PayByBoleto({ taxId: "123" }).execute({
			payments: router,
		});
		expect(line).toBe("0001");
		// A gateway without the method does not bind.
		// @ts-expect-error memoryGateway() does not take boleto.
		const missing: PaymentGateway<typeof boleto> = memoryGateway();
		expect(missing.supports("boleto")).toBe(false);
	});

	test("charge requires input when the method's input has a required field (#316)", async () => {
		const typesOnly = async () => {
			// @ts-expect-error boleto's input has a required taxId.
			await boletoGateway.charge({
				method: "boleto",
				amount: { amount: 1000, currency: "BRL" },
			});
			// card's input has a required returnUrl.
			// @ts-expect-error input is required for card.
			await memoryGateway().charge({
				method: "card",
				amount: { amount: 1000, currency: "BRL" },
			});
			// pix's input is all optional: input may be left out.
			await memoryGateway().charge({
				method: "pix",
				amount: { amount: 1000, currency: "BRL" },
			});
		};
		expect(typeof typesOnly).toBe("function");
	});
});
