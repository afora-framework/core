import { expect, test } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import { stripe } from "@afora/payments/std";
import {
	STRIPE_TEST_KEY,
	stripeServer,
} from "../../payments/tests/fixtures/stripe-server";
import { charged, placed, productOf, stockOf, storeOf } from "./store.fixtures";

// The bodies are those of Stripe, as `unknownKeys: "strip"` leaves them: a session completed names the payment, and
// a refund names it in the metadata the adapter wrote, beside its own id.
test("the webhook reads the payment of Stripe with no option, for a session and a refund (#656)", async () => {
	const server = stripeServer();
	const gateway = stripe({ secretKey: STRIPE_TEST_KEY, fetch: server.fetch });
	const store = storeOf(inMemoryProvider(), gateway as never);
	const id = await productOf(store, { stock: 3 });
	const order = await placed(store, id);
	const { paymentId } = await charged(store, order);
	server.settle(paymentId);
	const completed = {
		data: { object: { id: paymentId, metadata: {} } },
	};
	expect((await store.run("orderPaid", completed)).outcomes).toEqual(["paid"]);
	expect((await store.run("orderPaid", completed)).outcomes).toEqual(["none"]);

	const refund = await gateway.refund(await gateway.find(paymentId));
	const told = {
		data: { object: { id: refund.id, metadata: { payment: paymentId } } },
	};
	expect((await store.run("orderPaid", told)).outcomes).toEqual(["refunded"]);
	expect(await stockOf(store, id)).toBe(2);

	// Of another application of the same account: nothing is found, nothing is done.
	const other = { data: { object: { id: "cs_test_of_another" } } };
	expect((await store.run("orderPaid", other)).outcomes).toEqual([]);
});
