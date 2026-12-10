import { describe, expect, test } from "bun:test";
import type { ContractRunner } from "@afora/core/testing";
import {
	card,
	type PaymentCapabilities,
	type PaymentGateway,
	paymentGatewayOf,
} from "@afora/payments";
import {
	type MemoryGateway,
	memoryGateway,
	paymentGatewayContract,
} from "@afora/payments/testing";

/** A runner that collects the cases, to run them here and count what fails. */
function collecting() {
	const cases: { name: string; body: () => unknown }[] = [];
	const prefix: string[] = [];
	const runner: ContractRunner = {
		describe(name, body) {
			prefix.push(name);
			body();
			prefix.pop();
		},
		it(name, body) {
			cases.push({ name: [...prefix, name].join(" > "), body });
		},
		expect: (value) => ({
			toBe(expected) {
				if (!Object.is(value, expected)) {
					throw new Error(`${String(value)} is not ${String(expected)}`);
				}
			},
			toEqual(expected) {
				if (!Bun.deepEquals(value, expected)) {
					throw new Error(
						`${JSON.stringify(value)} does not equal ${JSON.stringify(expected)}`,
					);
				}
			},
		}),
	};
	const failed = async () => {
		const names: string[] = [];
		for (const each of cases) {
			try {
				await each.body();
			} catch {
				names.push(each.name);
			}
		}
		return names;
	};
	return { runner, failed };
}

type Fault =
	| "none"
	| "capture keeps nothing"
	| "capture takes less"
	| "refund keeps nothing"
	| "refund refunds another amount"
	| "a whole refund leaves the payment paid"
	| "subscribe gives another plan"
	| "cancel does not cancel";

const backends: MemoryGateway[] = [];

/** A card gateway over the memory gateway, with one capability broken. */
function brokenOf(fault: Fault): PaymentGateway<typeof card> {
	const memory = memoryGateway({ methods: ["card"] });
	backends.push(memory);
	const capabilities: PaymentCapabilities = {
		capture: async (payment, amount) =>
			fault === "capture keeps nothing"
				? { ...payment, status: "paid", captured: amount }
				: memory.capture(payment, {
						amount:
							fault === "capture takes less"
								? { ...amount, amount: amount.amount - 1 }
								: amount,
					}),
		refund: async (payment, { amount, id }) => {
			if (fault === "refund keeps nothing") {
				return {
					id,
					paymentId: payment.id,
					method: payment.method,
					amount,
					status: "succeeded",
				};
			}
			const refund = await memory.refund(payment, {
				amount:
					fault === "refund refunds another amount"
						? { ...amount, amount: 1 }
						: amount,
				id,
			});
			return { ...refund, amount };
		},
		subscribe: async (plan, customer) => {
			const subscription = await memory.subscribe(plan, customer);
			return fault === "subscribe gives another plan"
				? { ...subscription, plan: "another" }
				: subscription;
		},
		cancel: async (id) => {
			const subscription = await memory.cancel(id);
			return fault === "cancel does not cancel"
				? { ...subscription, status: "active" }
				: subscription;
		},
	};
	return paymentGatewayOf({
		name: "broken",
		methods: [card],
		charge: (intent) => memory.charge(intent as never),
		async find(id) {
			const payment = await memory.find(id);
			return fault === "a whole refund leaves the payment paid" &&
				payment.status === "refunded"
				? { ...payment, status: "paid" }
				: payment;
		},
		capabilities,
	});
}

function settleBroken(id: string) {
	for (const memory of backends) {
		try {
			return memory.pay(id);
		} catch {}
	}
	throw new Error(`no memory gateway holds ${id}`);
}

async function failuresOf(fault: Fault) {
	const { runner, failed } = collecting();
	paymentGatewayContract(runner, {
		name: fault,
		create: () => brokenOf(fault),
		settle: (_gateway, payment) => settleBroken(payment.id),
		subscription: { plan: "plan_kit", customer: "customer_kit" },
	});
	return failed();
}

describe("the kit exercises each declared capability", () => {
	test("a gateway with nothing broken passes it (#316)", async () => {
		expect(await failuresOf("none")).toEqual([]);
	});

	for (const fault of [
		"capture keeps nothing",
		"capture takes less",
		"refund keeps nothing",
		"refund refunds another amount",
		"a whole refund leaves the payment paid",
		"subscribe gives another plan",
		"cancel does not cancel",
	] as const) {
		test(`a gateway whose ${fault} fails it (#316)`, async () => {
			expect((await failuresOf(fault)).length).toBeGreaterThan(0);
		});
	}

	test("a gateway that declares refund needs settle, or names it in unexercised (#316)", () => {
		const { runner } = collecting();
		expect(() =>
			paymentGatewayContract(runner, {
				create: () => memoryGateway({ methods: ["card"] }),
			}),
		).toThrow(/settings\.settle/);
		expect(() =>
			paymentGatewayContract(runner, {
				create: () =>
					memoryGateway({ methods: ["card"], capabilities: ["refund"] }),
				unexercised: ["refund"],
			}),
		).not.toThrow();
	});
});
