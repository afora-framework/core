import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	memoryLogProvider,
	memoryTracer,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import {
	type CustomerPortal,
	card,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	PaymentCustomerNotFound,
	Payments,
	paymentGatewayOf,
	paymentRouterOf,
} from "@afora/payments";
import { stripe } from "@afora/payments/std";
import { memoryGateway } from "@afora/payments/testing";
import { STRIPE_TEST_KEY, stripeServer } from "./fixtures/stripe-server";

const returnUrl = "https://shop.example/account";

const answering = (answer: unknown) =>
	paymentGatewayOf({
		name: "answering",
		methods: [card],
		charge: () => Promise.reject(new Error("not here")),
		find: () => Promise.reject(new Error("not here")),
		capabilities: { customerPortal: async () => answer as CustomerPortal },
	});

describe("customerPortal of the Stripe adapter", () => {
	test("is a billing portal session of the customer (#558)", async () => {
		const server = stripeServer();
		const gateway = stripe({ secretKey: STRIPE_TEST_KEY, fetch: server.fetch });
		const portal = await gateway.customerPortal({
			customer: "cus_Fixture",
			returnUrl,
		});
		expect(portal.redirectUrl).toStartWith("https://billing.stripe.com/");
		// Stripe says the link is short-lived, and not until when.
		expect(Object.keys(portal)).toEqual(["redirectUrl"]);
		expect(server.requests).toEqual([
			{
				method: "POST",
				path: "/v1/billing_portal/sessions",
				body: new URLSearchParams({
					customer: "cus_Fixture",
					return_url: returnUrl,
				}).toString(),
			},
		]);
	});

	test("an unknown customer is an exception of the layer Service (#558)", async () => {
		const gateway = stripe({
			secretKey: STRIPE_TEST_KEY,
			fetch: stripeServer().fetch,
		});
		const error = await gateway
			.customerPortal({ customer: "cus_other", returnUrl })
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(PaymentCustomerNotFound);
		expect(error.layer).toBe(ExceptionLayers.Service);
		expect(error.details).toEqual({ gateway: "stripe", customer: "cus_other" });
	});
});

describe("the returnUrl of customerPortal", () => {
	test("is refused before any call unless it is an absolute https: URL, or http://localhost (#558)", async () => {
		const server = stripeServer();
		const memory = memoryGateway({ customers: ["cus_Fixture"] });
		const overHttp = stripe({
			secretKey: STRIPE_TEST_KEY,
			fetch: server.fetch,
		});
		for (const gateway of [memory, overHttp]) {
			for (const wrong of [
				undefined,
				"",
				"account",
				"/account",
				"//shop.example",
				"https:shop.example",
				" https://shop.example",
				"https://",
				"http://shop.example",
				"http://localhost.shop.example",
				"http://localhost@shop.example",
				"ftp://localhost",
				"https://shop.example@other.example/account",
				"https://user:password@shop.example/account",
				"https://:password@shop.example/account",
				"http://user@localhost:3000/account",
				"javascript:alert(1)",
			]) {
				await expect(
					gateway.customerPortal({
						customer: "cus_Fixture",
						returnUrl: wrong as string,
					}),
				).rejects.toBeInstanceOf(InvalidPaymentRequest);
			}
			await expect(
				gateway.customerPortal({ customer: "", returnUrl }),
			).rejects.toBeInstanceOf(InvalidPaymentRequest);
		}
		expect(memory.calls()).toEqual([]);
		expect(server.requests).toEqual([]);
		for (const right of [
			returnUrl,
			"http://localhost:3000/account",
			"https://localhost",
		]) {
			await memory.customerPortal({
				customer: "cus_Fixture",
				returnUrl: right,
			});
		}
	});
});

describe("customerPortal as a capability", () => {
	test("a gateway that does not declare it says so and throws, a router too (#558)", async () => {
		const without = memoryGateway({ methods: ["card"], capabilities: [] });
		const request = { customer: "customer_1", returnUrl };
		for (const gateway of [without, paymentRouterOf({ card: without })]) {
			expect(gateway.has("customerPortal")).toBe(false);
			await expect(gateway.customerPortal(request)).rejects.toBeInstanceOf(
				PaymentCapabilityMissing,
			);
		}
	});

	test("a router asks each gateway that declares it until one knows the customer (#558)", async () => {
		const router = paymentRouterOf({
			card: memoryGateway({ customers: ["customer_1"] }),
			pix: memoryGateway({ customers: ["customer_2"] }),
		});
		for (const customer of ["customer_1", "customer_2"]) {
			const portal = await router.customerPortal({ customer, returnUrl });
			expect(portal.redirectUrl).toStartWith("https://pay.memory.example/");
			expect(portal.expiresAt?.getTime()).toBeGreaterThan(Date.now());
		}
		await expect(
			router.customerPortal({ customer: "customer_3", returnUrl }),
		).rejects.toBeInstanceOf(PaymentCustomerNotFound);
	});
});

const AccountNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "AccountNotFound",
	message: () => "There is no account.",
});

class Account extends entityOf(
	blueprintOf((ctx) => ({ owner: ctx.string, customer: ctx.string })),
	{ unique: ["owner"] },
) {}
const Accounts = repositoryOf({
	entity: Account,
	actions: ["create", "findByOwner"],
});

/** The operation of docs/payments.md: the customer comes from the caller's record. */
class OpenBilling extends useCaseOf({
	name: "OpenBilling",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: { context: { userId: "subject" } },
	dependencies: { accounts: Accounts, payments: Payments },
}) {
	override async execute({
		accounts = this.dependencies.accounts,
		payments = this.dependencies.payments,
	} = {}) {
		const account = await accounts.findByOwner(this.context.userId);
		if (!account) throw new AccountNotFound({ source: "OpenBilling" });
		const { redirectUrl } = await payments.customerPortal({
			customer: account.customer,
			returnUrl,
		});
		return { redirectUrl };
	}
}

describe("the link of customerPortal", () => {
	test("appears in no log line and no span (#558)", async () => {
		const log = memoryLogProvider();
		const tracer = memoryTracer();
		const app = applicationOf({
			name: "billing",
			entities: { Account },
			repositories: { Accounts },
			useCases: { OpenBilling },
			services: {
				payments: () => memoryGateway({ customers: ["customer_1"] }),
			},
			provider: inMemoryProvider(),
			log: { level: "debug", providers: [log] },
			trace: tracer,
		});
		await app.repositories.Accounts.create(
			new Account({ owner: "ana", customer: "customer_1" }),
		);
		const { redirectUrl } = await app.run(
			OpenBilling,
			{},
			{ context: { userId: "ana" } },
		);
		expect(redirectUrl).toStartWith("https://pay.memory.example/portal/");
		const spans = tracer.spans.map(({ name, attributes }) => ({
			name,
			attributes,
		}));
		expect(spans.length).toBeGreaterThan(0);
		expect(log.entries.length).toBeGreaterThan(0);
		const written = JSON.stringify([log.entries, spans]);
		expect(written).not.toContain("pay.memory.example");
	});

	test("appears in no error, when the gateway answers with what is not valid (#558)", async () => {
		const secret = "secret-of-the-link";
		for (const answer of [
			undefined,
			{ redirectUrl: `javascript:${secret}` },
			{ redirectUrl: `/${secret}` },
			{
				redirectUrl: `https://billing.example/${secret}`,
				expiresAt: "tomorrow",
			},
		]) {
			const error = await answering(answer)
				.customerPortal({ customer: "customer_1", returnUrl })
				.catch((caught) => caught);
			expect(error).toBeInstanceOf(InvalidPaymentResponse);
			expect(Bun.inspect(error, { depth: 10 })).not.toContain(secret);
			expect(JSON.stringify(error)).not.toContain(secret);
		}
	});
});
