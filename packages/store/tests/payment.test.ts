import { expect, test } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { memoryGateway } from "@afora/payments/testing";
import {
	charged,
	orderOf,
	placed,
	productOf,
	refusalOf,
	stockOf,
	storeOf,
} from "./store.fixtures";

test("a webhook delivered twice, or twice at once, marks the order paid once (#656)", async () => {
	const store = storeOf();
	const order = await placed(store, await productOf(store));
	const { paymentId, body } = await charged(store, order);
	// Not paid yet: the body says nothing the gateway does not.
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["none"]);
	store.gateway.pay(paymentId);
	const outcomes = (
		await Promise.all([
			store.run("orderPaid", body),
			store.run("orderPaid", body),
		])
	).flatMap((answer) => answer.outcomes);
	expect(outcomes.sort()).toEqual(["none", "paid"]);
	const { paidAt, status } = await orderOf(store, order.id);
	expect(status).toBe("paid");
	store.clock.advance({ minutes: 5 });
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["none"]);
	expect((await orderOf(store, order.id)).paidAt).toEqual(paidAt);
	expect(store.gateway.calls()).not.toContain("refund");
});

test("asking to pay again gives the same charge (#656)", async () => {
	const store = storeOf();
	const order = await placed(store, await productOf(store));
	const first = await store.run("orderPay", { id: order.id }, "ana");
	expect(first.instructions).toHaveProperty("redirectUrl");
	expect(await store.run("orderPay", { id: order.id }, "ana")).toEqual(first);
	expect(
		store.gateway.calls().filter((call) => call === "charge"),
	).toHaveLength(1);
	const { item } = await store.run("orderMineGet", { id: order.id }, "ana");
	expect(JSON.stringify(item)).not.toContain(first.instructions.redirectUrl);
});

test("a payment of another amount or currency does not mark the order paid (#656)", async () => {
	for (const amount of [
		{ amount: 1, currency: "BRL" },
		{ amount: 1500, currency: "USD" },
	]) {
		const store = storeOf();
		const order = await placed(store, await productOf(store));
		const charge = await store.gateway.charge({
			method: "card",
			amount,
			reference: order.id,
			input: { returnUrl: "https://store.test/thanks" },
		});
		store.gateway.pay(charge.id);
		const { outcomes } = await store.run("orderPaid", {
			events: [{ paymentId: charge.id }],
		});
		expect(outcomes).toEqual(["mismatch"]);
		const stored = await orderOf(store, order.id);
		expect(stored.status).toBe("pending");
		expect(stored.paymentIssue).toContain(charge.id);
	}
});

test("a payment that comes after the order expired is refunded, and the stock goes back once (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 3 });
	const order = await placed(store, id);
	const { paymentId, body } = await charged(store, order);
	store.clock.advance({ hours: 1 });
	await store.App.deliveries.drain();
	store.gateway.pay(paymentId);
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["late"]);
	await store.jobs();
	await store.run("orderPaid", body);
	await store.jobs();
	expect((await orderOf(store, order.id)).status).toBe("cancelled");
	expect((await store.gateway.find(paymentId)).status).toBe("refunded");
	expect(
		store.gateway.calls().filter((call) => call === "refund"),
	).toHaveLength(1);
	expect(await stockOf(store, id)).toBe(3);
});

test("a payment that comes before the job keeps the order, and the job does nothing (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 3 });
	const order = await placed(store, id);
	const { paymentId, body } = await charged(store, order);
	store.clock.advance({ hours: 1 });
	store.gateway.pay(paymentId);
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["paid"]);
	await store.App.deliveries.drain();
	expect((await orderOf(store, order.id)).status).toBe("paid");
	expect(await stockOf(store, id)).toBe(2);
});

test("a second payment of a paid order is refunded, and the first is kept (#656)", async () => {
	const store = storeOf();
	const order = await placed(store, await productOf(store));
	const { paymentId, body } = await charged(store, order);
	store.gateway.pay(paymentId);
	await store.run("orderPaid", body);
	const second = await store.gateway.charge({
		method: "card",
		amount: { amount: 1500, currency: "BRL" },
		reference: order.id,
		input: { returnUrl: "https://store.test/thanks" },
	});
	store.gateway.pay(second.id);
	await store.run("orderPaid", { events: [{ paymentId: second.id }] });
	await store.jobs();
	expect((await store.gateway.find(second.id)).status).toBe("refunded");
	expect((await store.gateway.find(paymentId)).status).toBe("paid");
	expect(await orderOf(store, order.id)).toMatchObject({
		status: "paid",
		paymentId,
	});
});

test("a gateway without refunds leaves the late payment to be refunded by hand, and says so (#656)", async () => {
	const store = storeOf(
		inMemoryProvider(),
		memoryGateway({ capabilities: ["verifyWebhook"] }),
	);
	const order = await placed(store, await productOf(store));
	const { paymentId, body } = await charged(store, order);
	await store.run("orderCancel", { id: order.id }, "ana");
	store.gateway.pay(paymentId);
	expect((await store.run("orderPaid", body)).outcomes).toEqual(["late"]);
	expect((await orderOf(store, order.id)).paymentIssue).toContain("by hand");
});

test("a webhook of a payment of nobody changes nothing (#656)", async () => {
	const store = storeOf();
	for (const body of [
		{},
		{ events: [{ paymentId: "pay_other" }] },
		{ events: "x" },
		{ data: { object: { id: 5 } } },
	]) {
		expect((await store.run("orderPaid", body)).outcomes).toEqual([]);
	}
});

test("a refund gives the money back once, and the stock only with restock (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	for (const [restock, left] of [
		[undefined, 4],
		[true, 4],
	] as const) {
		const order = await placed(store, id);
		expect(
			statusOf(await refusalOf(store.run("orderRefund", { id: order.id }))),
		).toBe(409);
		const { paymentId, body } = await charged(store, order);
		store.gateway.pay(paymentId);
		await store.run("orderPaid", body);
		const { item } = await store.run("orderRefund", { id: order.id, restock });
		// The gateway is asked by a job, once this is stored.
		expect(item.status).toBe("paid");
		await store.jobs();
		expect((await orderOf(store, order.id)).status).toBe("refunded");
		expect((await store.gateway.find(paymentId)).status).toBe("refunded");
		expect(
			statusOf(
				await refusalOf(store.run("orderRefund", { id: order.id, restock })),
			),
		).toBe(409);
		// The gateway tells the refund too.
		expect((await store.run("orderPaid", body)).outcomes).toEqual(["none"]);
		expect(await stockOf(store, id)).toBe(left);
	}
});
