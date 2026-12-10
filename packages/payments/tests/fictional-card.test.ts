import { describe, expect, it } from "bun:test";
import { paymentGatewayContract } from "@afora/payments/testing";
import {
	fictionalCard,
	fictionalComplete,
	fictionalWebhookOf,
} from "./fixtures/fictional-card";

// A card adapter with another wire format and other ids passes the same kit.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "a fictitious card adapter",
		create: () => fictionalCard(),
		settle: (_gateway, payment) => fictionalComplete(payment.id),
		webhook: {
			request: (_gateway, input) => fictionalWebhookOf(input.event, input),
		},
	},
);
