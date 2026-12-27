import { afterAll, describe, expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import {
	charged,
	orderOf,
	paid,
	placed,
	productOf,
	refusalOf,
	stockOf,
	storeOf,
} from "./store.fixtures";
import { databases } from "./stores.fixtures";

type Refund = MemoryGateway["refund"];

/** A gateway in memory whose refunds go through `refund`, and whose reads through `find`. */
function gatewayOf(
	over: (gateway: MemoryGateway) => Partial<MemoryGateway>,
): MemoryGateway {
	const gateway = memoryGateway();
	return { ...gateway, ...over(gateway) };
}

/** Refunds, and then loses the answer of the first one. */
const losingTheAnswer = () => {
	let isFirst = true;
	return gatewayOf((gateway) => ({
		refund: (async (...args: Parameters<Refund>) => {
			const refund = await gateway.refund(...args);
			if (!isFirst) return refund;
			isFirst = false;
			throw new Error("The connection was lost.");
		}) as Refund,
	}));
};

const refunds = ({ gateway }: { gateway: MemoryGateway }) =>
	gateway.calls().filter((call) => call === "refund").length;
const charges = ({ gateway }: { gateway: MemoryGateway }) =>
	gateway.calls().filter((call) => call === "charge").length;

/** Makes what waits to be tried again due, and runs it. */
const later = async (store: ReturnType<typeof storeOf>) => {
	store.clock.advance({ minutes: 20 });
	await store.jobs();
};

for (const database of databases) {
	describe(`money on ${database.name}`, () => {
		afterAll(() => database.close());

		const opened = async (gateway?: MemoryGateway) => {
			const store = storeOf(await database.make(), gateway);
			await store.App.migrate({ mode: "apply" });
			return store;
		};

		test("a webhook decides on the payment as it is once it holds the order (#656)", async () => {
			let hold: Promise<void> | undefined;
			let reached = () => {};
			const gateway = gatewayOf((inner) => ({
				find: async (id) => {
					const payment = await inner.find(id);
					if (hold === undefined) return payment;
					const wait = hold;
					hold = undefined;
					reached();
					await wait;
					return payment;
				},
			}));
			const store = await opened(gateway);
			const order = await placed(store, await productOf(store));
			const { paymentId, body } = await charged(store, order);
			gateway.pay(paymentId);
			let release = () => {};
			hold = new Promise((resolve) => {
				release = resolve;
			});
			const isAt = new Promise<void>((resolve) => {
				reached = resolve;
			});
			const first = store.run("orderPaid", body);
			await isAt;
			// Refunded at the gateway while the first webhook holds an older answer.
			await gateway.refund(await gateway.find(paymentId));
			const second = store.run("orderPaid", body);
			await Bun.sleep(20);
			release();
			await Promise.all([first, second]);
			expect((await orderOf(store, order.id)).status).not.toBe("paid");
		});

		test("a refund whose answer was lost is made once, and its products go back once (#656)", async () => {
			for (const isToldFirst of [true, false]) {
				const store = await opened(losingTheAnswer());
				const productId = await productOf(store, { stock: 5 });
				const { id, paymentId, body } = await paid(store, productId, 2);
				await store.run("orderRefund", { id, restock: true });
				await store.jobs();
				expect((await orderOf(store, id)).status).toBe("paid");
				if (isToldFirst) {
					expect((await store.run("orderPaid", body)).outcomes).toEqual([
						"refunded",
					]);
				}
				await later(store);
				await store.run("orderPaid", body);
				expect((await orderOf(store, id)).status).toBe("refunded");
				expect((await store.gateway.find(paymentId)).status).toBe("refunded");
				expect(await stockOf(store, productId)).toBe(5);
				expect(refunds(store)).toBe(1);
			}
		});

		test("a payment that comes late is refunded once and stays written, also when the answer was lost (#656)", async () => {
			const store = await opened(losingTheAnswer());
			const order = await placed(store, await productOf(store));
			const { paymentId, body } = await charged(store, order);
			await store.run("orderCancel", { id: order.id }, "ana");
			store.gateway.pay(paymentId);
			expect((await store.run("orderPaid", body)).outcomes).toEqual(["late"]);
			await store.jobs();
			expect((await orderOf(store, order.id)).paymentIssue).toContain(
				paymentId,
			);
			await store.run("orderPaid", body);
			await later(store);
			const { paymentIssue, status } = await orderOf(store, order.id);
			expect(status).toBe("cancelled");
			expect(paymentIssue).toContain(`${paymentId} was refunded`);
			expect(refunds(store)).toBe(1);
		});
	});
}

test("an order is charged again when its charge can no longer be paid, and only then (#656)", async () => {
	const store = storeOf();
	const order = await placed(store, await productOf(store));
	const first = await store.run("orderPay", { id: order.id }, "ana");
	const { paymentId } = await orderOf(store, order.id);
	store.gateway.fail(String(paymentId));
	const second = await store.run("orderPay", { id: order.id }, "ana");
	expect(second).not.toEqual(first);
	expect(await store.run("orderPay", { id: order.id }, "ana")).toEqual(second);
	expect(charges(store)).toBe(2);
	const { paymentId: other } = await orderOf(store, order.id);
	expect((await store.gateway.find(String(other))).reference).not.toBe(
		(await store.gateway.find(String(paymentId))).reference,
	);
});

test("of two charges that were both paid the order keeps one, in any order (#656)", async () => {
	for (const isOldFirst of [true, false]) {
		// The gateway says "failed" of a card refused on a page that is still open.
		const declined = new Set<string>();
		const gateway = gatewayOf((inner) => ({
			find: async (id) => {
				const payment = await inner.find(id);
				return declined.has(id) ? { ...payment, status: "failed" } : payment;
			},
		}));
		const store = storeOf(undefined, gateway);
		const order = await placed(store, await productOf(store));
		const { paymentId: old } = await charged(store, order);
		declined.add(old);
		const { paymentId: again } = await charged(store, order);
		expect(again).not.toBe(old);
		declined.clear();
		gateway.pay(old);
		gateway.pay(again);
		const [kept, returned] = isOldFirst ? [old, again] : [again, old];
		for (const paymentId of [kept, returned]) {
			await store.run("orderPaid", { events: [{ paymentId }] });
		}
		await store.jobs();
		expect(await orderOf(store, order.id)).toMatchObject({
			status: "paid",
			paymentId: kept,
		});
		expect((await gateway.find(kept)).status).toBe("paid");
		expect((await gateway.find(returned)).status).toBe("refunded");
	}
});

test("what is written of a payment that did not fit stays when the right one comes, and it can be refunded (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 4 });
	const order = await placed(store, id);
	const other = await store.gateway.charge({
		method: "card",
		amount: { amount: 1000, currency: "BRL" },
		reference: order.id,
		input: { returnUrl: "https://store.test/thanks" },
	});
	store.gateway.pay(other.id);
	await store.run("orderPaid", { events: [{ paymentId: other.id }] });
	const { paymentId, body } = await charged(store, order);
	store.gateway.pay(paymentId);
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["paid"]);
	const stored = await orderOf(store, order.id);
	expect(stored.status).toBe("paid");
	expect(stored.paymentIssue).toContain(other.id);

	const refund = { id: order.id, paymentId: other.id };
	// It took no products, so it gives none back.
	expect(
		statusOf(
			await refusalOf(store.run("orderRefund", { ...refund, restock: true })),
		),
	).toBe(409);
	expect(
		statusOf(
			await refusalOf(
				store.run("orderRefund", { id: order.id, paymentId: "pay_other" }),
			),
		),
	).toBe(409);
	await store.run("orderRefund", refund);
	await store.jobs();
	expect((await store.gateway.find(other.id)).status).toBe("refunded");
	expect((await store.gateway.find(paymentId)).status).toBe("paid");
	expect((await orderOf(store, order.id)).status).toBe("paid");
	expect(await stockOf(store, id)).toBe(3);
});

test("a payment that cannot be refunded does not stop the others of its webhook (#656)", async () => {
	for (const name of ["InvalidPaymentRequest", "Error"]) {
		const gateway = gatewayOf(() => ({
			refund: (async () => {
				throw Object.assign(new Error("The time to refund is over."), { name });
			}) as unknown as Refund,
		}));
		const store = storeOf(undefined, gateway);
		const id = await productOf(store);
		const late = await placed(store, id);
		const { paymentId: lateId } = await charged(store, late);
		await store.run("orderCancel", { id: late.id }, "ana");
		const good = await placed(store, id);
		const { paymentId: goodId } = await charged(store, good);
		gateway.pay(lateId);
		gateway.pay(goodId);
		const { outcomes } = await store.run("orderPaid", {
			events: [{ paymentId: lateId }, { paymentId: goodId }],
		});
		expect([...outcomes].sort()).toEqual(["late", "paid"]);
		await store.jobs();
		expect((await orderOf(store, good.id)).status).toBe("paid");
		expect((await orderOf(store, late.id)).paymentIssue).toContain(
			name === "Error" ? "is to be refunded" : "refund it by hand",
		);
	}
});

test("a refund has another id only after the gateway failed one (#656)", async () => {
	const ids: unknown[] = [];
	const answers: (() => "failed" | "succeeded")[] = [
		() => {
			throw new Error("The connection was lost.");
		},
		() => "failed",
		() => "succeeded",
	];
	const gateway = gatewayOf(() => ({
		refund: (async (
			payment: { id: string; method: string; captured: object },
			options: { id: string },
		) => {
			ids.push(options.id);
			return {
				id: options.id,
				paymentId: payment.id,
				method: payment.method,
				amount: payment.captured,
				status: answers.shift()?.(),
			};
		}) as unknown as Refund,
	}));
	const store = storeOf(undefined, gateway);
	const { id } = await paid(store, await productOf(store));
	await store.run("orderRefund", { id });
	await store.jobs();
	await later(store);
	expect(ids).toHaveLength(2);
	expect(ids[1]).toBe(ids[0]);
	const failed = await orderOf(store, id);
	expect(failed.status).toBe("paid");
	expect(failed.paymentIssue).toContain("did not refund");
	await store.run("orderRefund", { id });
	await store.jobs();
	expect(ids).toHaveLength(3);
	expect(ids[2]).not.toBe(ids[1]);
	expect((await orderOf(store, id)).status).toBe("refunded");
});

test("the job of a refund is not for a caller (#656)", async () => {
	const store = storeOf();
	const { id, paymentId } = await paid(store, await productOf(store));
	await store.run("orderRefund", { id });
	expect(
		statusOf(await refusalOf(store.run("orderReturnMoney", { id, paymentId }))),
	).toBe(404);
	expect(refunds(store)).toBe(0);
});
