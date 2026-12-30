import { describe, expect, it } from "bun:test";
import { recordedRunner } from "@afora/core/testing";
import { memoryGateway, paymentGatewayContract } from "@afora/payments/testing";
import { recorded } from "../../../tests/support/record";

// The in-memory gateway (card and pix, every capability) passes the kit.
const recording = recordedRunner(
	recorded("payments-memory", { describe, it, expect }),
);
paymentGatewayContract(recording.runner, {
	name: "memory",
	create: () => memoryGateway(),
	settle: (gateway, payment) => gateway.pay(payment.id),
	completeCheckout: (gateway, { id }) => gateway.completeCheckout(id).id,
	subscription: { plan: "plan_kit", customer: "customer_kit" },
	webhook: {
		request: (gateway, { event, timestamp, valid }) =>
			gateway.webhookOf([event], {
				timestamp,
				...(valid ? {} : { secret: `whsec_${btoa("not-the-secret")}` }),
			}),
	},
});

// Registered after the suite above, so it sees how every case of it ended.
it("on memory every case of the payments kit asserts (#692)", () => {
	const { cases } = recording.report();
	expect(cases.length).toBeGreaterThan(20);
	expect(
		cases.filter(({ assertions }) => assertions === 0).map(({ path }) => path),
	).toEqual([]);
});

// A gateway that declares less is tested on less: what it lacks must throw.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "memory, card only, no capabilities",
		create: () => memoryGateway({ methods: ["card"], capabilities: [] }),
	},
);
