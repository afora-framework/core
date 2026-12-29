import { describe, expect, it, test } from "bun:test";
import { apiPix, type Fetch } from "@afora/payments/std";
import { paymentGatewayContract } from "@afora/payments/testing";

/**
 * The kit against the Pix sandbox of a provider, run only with every one of
 * PIX_BASE_URL, PIX_CLIENT_ID, PIX_CLIENT_SECRET, PIX_KEY, PIX_CERT and
 * PIX_CERT_KEY set (PIX_TOKEN_URL is optional); skipped without them. The
 * certificate and its key are PEM, presented over mutual TLS by the `fetch`
 * the adapter is given. No payer settles a payment here, so a refund is not
 * exercised. It has not run against any provider yet.
 */
const env = process.env;
const [baseUrl, clientId, clientSecret, key, cert, certKey] = [
	env.PIX_BASE_URL,
	env.PIX_CLIENT_ID,
	env.PIX_CLIENT_SECRET,
	env.PIX_KEY,
	env.PIX_CERT,
	env.PIX_CERT_KEY,
];

// In the live job every variable is set: the kit is never skipped there.
test("the live Pix job does not skip the kit (#671)", () => {
	if (env.GITHUB_JOB === "live-pix") {
		expect(
			[baseUrl, clientId, clientSecret, key, cert, certKey].every(Boolean),
		).toBe(true);
	}
});

if (baseUrl && clientId && clientSecret && key && cert && certKey) {
	const fetcher: Fetch = (input, init) =>
		fetch(input, { ...init, tls: { cert, key: certKey } });
	const create = () =>
		apiPix({
			baseUrl,
			oauth: {
				clientId,
				clientSecret,
				...(env.PIX_TOKEN_URL ? { tokenUrl: env.PIX_TOKEN_URL } : {}),
			},
			key,
			fetch: fetcher,
		});

	paymentGatewayContract(
		{ describe, it, expect },
		{
			name: "API Pix sandbox",
			create,
			// Settling needs a payer: not here.
			unexercised: ["refund"],
		},
	);

	describe("a charge of the sandbox", () => {
		const amount = { amount: 100, currency: "BRL" } as const;

		it("is found pending, with nothing captured (#671)", async () => {
			const gateway = create();
			const charge = await gateway.charge({ method: "pix", amount });
			const found = await gateway.find(charge.id);
			expect(found.status).toBe("pending");
			expect(found.amount).toEqual(amount);
			expect(found.captured.amount).toBe(0);
		});

		// The specification keeps an expired immediate charge ATIVA.
		it("that expired is still pending, with nothing captured (#671)", async () => {
			const gateway = create();
			const charge = await gateway.charge({
				method: "pix",
				amount,
				input: { expiresIn: 1 },
			});
			await Bun.sleep(2000);
			const found = await gateway.find(charge.id);
			expect(found.status).toBe("pending");
			expect(found.captured.amount).toBe(0);
		});
	});
} else {
	test.skip("Pix sandbox: set PIX_BASE_URL, PIX_CLIENT_ID, PIX_CLIENT_SECRET, PIX_KEY, PIX_CERT and PIX_CERT_KEY to run the kit (#671)", () => {});
}
