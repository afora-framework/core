import { describe, expect, it, test } from "bun:test";
import { join } from "node:path";
import { paymentGatewayContract } from "@afora/payments/testing";
import {
	outsidePix,
	SANDBOX_WEBHOOK_SECRET,
	sandboxPay,
	sandboxWebhook,
} from "./fixtures/outside-pix/src/index";

// A third-party Pix package: a gateway made with paymentGatewayOf, its
// builder made with serviceFactoryOf, the same kit, and a catalog entry in
// the "afora".services field of its package.json.
paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "a third-party Pix package",
		use: "outsidePix",
		create: outsidePix({ account: "kit" }),
		settle: (_gateway, payment) => sandboxPay(payment.id),
		webhook: {
			timestamped: false,
			request: (_gateway, { event, valid }) =>
				sandboxWebhook(
					[
						{
							kind: "SETTLED",
							txid: event.type === "paid" ? event.paymentId : "",
							e2e: "E99999999202612101200abcdefghijk",
							cents: String(event.type === "paid" ? event.amount.amount : 0),
						},
					],
					valid ? SANDBOX_WEBHOOK_SECRET : "not-the-secret",
				),
		},
	},
);

describe("a third-party Pix package names itself in the catalog", () => {
	test('its package.json has an "afora".services entry in the shape of the service catalog, whose export is the builder (#316)', async () => {
		const dir = join(import.meta.dir, "fixtures/outside-pix");
		const manifest = await Bun.file(join(dir, "package.json")).json();
		const [entry] = manifest.afora.services;
		expect(Object.keys(entry).sort()).toEqual([
			"description",
			"export",
			"module",
			"name",
			"options",
		]);
		expect(entry.module).toBe(manifest.name);
		expect(entry.name).toBe("outsidePix");
		const module = (await import(join(dir, manifest.exports["."]))) as Record<
			string,
			unknown
		>;
		expect(typeof module[entry.export]).toBe("function");
	});
});
