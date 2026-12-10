import { describe, expect, it } from "bun:test";
import { apiPix } from "@afora/payments/std";
import { paymentGatewayContract } from "@afora/payments/testing";
import {
	API_PIX_BASE,
	API_PIX_CLIENT,
	API_PIX_KEY,
	API_PIX_WEBHOOK_SECRET,
	apiPixServer,
	apiPixWebhookBodyOf,
	apiPixWebhookOf,
	settleApiPix,
} from "./fixtures/api-pix-server";

// The generic API Pix adapter over a server that answers in the format of
// the specification: the same kit as every other gateway.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "apiPix over fixtures",
		create: () =>
			apiPix({
				baseUrl: API_PIX_BASE,
				oauth: API_PIX_CLIENT,
				key: API_PIX_KEY,
				fetch: apiPixServer().fetch,
				webhook: {
					scheme: "hmac-sha256",
					header: "x-webhook-signature",
					secrets: [API_PIX_WEBHOOK_SECRET],
				},
			}),
		settle: (_gateway, payment) => settleApiPix(payment.id),
		webhook: {
			// The signature covers the body only: no timestamp to go stale.
			timestamped: false,
			request: (_gateway, { event, valid }) =>
				apiPixWebhookOf(
					apiPixWebhookBodyOf(event),
					valid ? undefined : "not-the-secret",
				),
		},
	},
);

describe("the base URL", () => {
	it("is used without its trailing slashes, in linear time (#316)", async () => {
		const server = apiPixServer();
		const gateway = apiPix({
			baseUrl: `${API_PIX_BASE}///`,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
			fetch: server.fetch,
		});
		const charge = await gateway.charge({
			method: "pix",
			amount: { amount: 100, currency: "BRL" },
		});
		expect(server.requests.at(-1)?.path).toBe(`/cob/${charge.id}`);
		const started = performance.now();
		apiPix({
			baseUrl: `https://x${"/".repeat(100_000)}a`,
			oauth: API_PIX_CLIENT,
			key: API_PIX_KEY,
		});
		expect(performance.now() - started).toBeLessThan(1000);
	});
});
