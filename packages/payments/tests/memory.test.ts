import { describe, expect, it } from "bun:test";
import { memoryGateway, paymentGatewayContract } from "@afora/payments/testing";

// The in-memory gateway (card and pix, every capability) passes the kit.
paymentGatewayContract(
	{ describe, it, expect },
	{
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
	},
);

// A gateway that declares less is tested on less: what it lacks must throw.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "memory, card only, no capabilities",
		create: () => memoryGateway({ methods: ["card"], capabilities: [] }),
	},
);
