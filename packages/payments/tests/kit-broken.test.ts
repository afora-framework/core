import { describe, expect, test } from "bun:test";
import { blueprintOf } from "@afora/core";
import type { ContractRunner } from "@afora/core/testing";
import {
	card,
	type Payment,
	type PaymentCapabilities,
	type PaymentGateway,
	PaymentNotFound,
	paymentGatewayOf,
	paymentMethodOf,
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
	| "cancel does not cancel"
	| "findSubscription keeps the subscription active"
	| "findSubscription gives one it does not hold"
	| "webhooks give another subscription"
	| "capture keeps the status authorized"
	| "a partial capture captures all"
	| "find gives the last payment charged"
	| "find keeps the first settled read";

const backends: MemoryGateway[] = [];

/** A card gateway over the memory gateway, with one capability broken. */
function brokenOf(fault: Fault): PaymentGateway<typeof card> {
	const memory = memoryGateway({ methods: ["card"] });
	backends.push(memory);
	let last: string | undefined;
	const cache = new Map<string, Payment>();
	const capabilities: PaymentCapabilities = {
		capture: async (payment, amount) =>
			fault === "capture keeps the status authorized"
				? {
						...(await memory.capture(payment, { amount })),
						status: "authorized",
					}
				: fault === "a partial capture captures all"
					? memory.capture(payment)
					: fault === "capture keeps nothing"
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
		findSubscription: async (id) => {
			if (fault === "findSubscription gives one it does not hold") {
				return { id, plan: "p", customer: "c", status: "active" };
			}
			const subscription = await memory.findSubscription(id);
			return fault === "findSubscription keeps the subscription active"
				? { ...subscription, status: "active" }
				: subscription;
		},
		verifyWebhook: async (request) =>
			(await memory.verifyWebhook(request)).map((event) =>
				fault === "webhooks give another subscription" &&
				"subscription" in event
					? { ...event, subscription: { ...event.subscription, id: "other" } }
					: event,
			),
	};
	return paymentGatewayOf({
		name: "broken",
		methods: [card],
		async charge(intent) {
			const charged = await memory.charge(intent as never);
			last = charged.id;
			return charged;
		},
		async find(asked) {
			const id =
				fault === "find gives the last payment charged" && last ? last : asked;
			const payment = await memory.find(id);
			if (fault === "find keeps the first settled read") {
				const kept = cache.get(id);
				if (kept !== undefined) return kept;
				if (payment.status !== "pending") cache.set(id, payment);
			}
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
		webhook: {
			// Every memory gateway signs with the same default secret.
			request: (_gateway, { event, timestamp, valid }) =>
				memoryGateway().webhookOf([event], {
					timestamp,
					...(valid ? {} : { secret: `whsec_${btoa("not-the-secret")}` }),
				}),
		},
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
		"capture keeps the status authorized",
		"a partial capture captures all",
		"find gives the last payment charged",
		"find keeps the first settled read",
	] as const) {
		test(`a gateway whose ${fault} fails it (#316)`, async () => {
			expect((await failuresOf(fault)).length).toBeGreaterThan(0);
		});
	}

	for (const fault of [
		"findSubscription keeps the subscription active",
		"findSubscription gives one it does not hold",
		"webhooks give another subscription",
	] as const) {
		test(`a gateway whose ${fault} fails it (#559)`, async () => {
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

describe("the kit exercises capture for any method that has it", () => {
	const hold = paymentMethodOf({
		name: "hold",
		input: blueprintOf((ctx) => ({ note: ctx.optional.string })),
		instructions: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
		capture: true,
	});
	/** A gateway of a third-party method with a capture step; `broken`: capture does nothing. */
	function holdGateway(broken: boolean) {
		const store = new Map<string, Payment>();
		let sequence = 0;
		const gateway = paymentGatewayOf({
			name: "holdGateway",
			methods: [hold],
			async charge(intent) {
				const id = `h${++sequence}`;
				const zero = { amount: 0, currency: intent.amount.currency };
				store.set(id, {
					id,
					method: "hold",
					status: "pending",
					amount: intent.amount,
					captured: zero,
					refunded: zero,
				});
				return {
					id,
					status: "pending",
					instructions: { redirectUrl: "https://x.example/" },
				};
			},
			async find(id) {
				const payment = store.get(id);
				if (!payment) {
					throw new PaymentNotFound({
						source: "holdGateway",
						details: { gateway: "holdGateway", id },
					});
				}
				return { ...payment };
			},
			capabilities: {
				async capture(payment, amount) {
					if (broken) return payment;
					const captured = {
						...payment,
						status: "paid" as const,
						captured: amount,
					};
					store.set(payment.id, captured);
					return captured;
				},
			},
		});
		return { gateway, store };
	}
	const failuresOfHold = async (broken: boolean) => {
		const { runner, failed } = collecting();
		const stores: Map<string, Payment>[] = [];
		paymentGatewayContract(runner, {
			name: "hold",
			create: () => {
				const made = holdGateway(broken);
				stores.push(made.store);
				return made.gateway;
			},
			settle: (_gateway, payment) => {
				for (const store of stores) {
					const held = store.get(payment.id);
					if (held) store.set(payment.id, { ...held, status: "authorized" });
				}
			},
			intents: {
				hold: { method: "hold", amount: { amount: 1000, currency: "BRL" } },
			},
		});
		return failed();
	};

	test("a third-party method with capture passes when capture works, and fails when it does nothing (#316)", async () => {
		expect(await failuresOfHold(false)).toEqual([]);
		expect((await failuresOfHold(true)).length).toBeGreaterThan(0);
	});
});
