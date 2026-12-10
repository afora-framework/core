import { afterEach, describe, expect, test } from "bun:test";
import {
	compileRoutes,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	httpOptionsIssue,
	signatureHeadersOf,
	verifyWebhook,
	WEBHOOK_SCHEMES,
	type WebhookOptions,
	webhookOptionsIssue,
} from "../../adapters";
import {
	blueprintOf,
	commandOf,
	InvalidOutputStage,
	InvalidWebhookSignature,
	outputOf,
	useCaseOf,
	WebhookSecretMissing,
} from "../../index";

const SECRET = "whsec_core_secret";
const encoder = new TextEncoder();

async function stripeHeader(body: string, secret = SECRET, t = now()) {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, encoder.encode(`${t}.${body}`)),
	);
	const hex = [...signature]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return `t=${t},v1=${hex}`;
}
const now = () => Math.floor(Date.now() / 1000);

let runs = 0;
class Paid extends useCaseOf({
	name: "Paid",
	blueprint: blueprintOf((ctx) => ({ type: ctx.string, amount: ctx.integer })),
	response: blueprintOf((ctx) => ({ type: ctx.string, amount: ctx.integer })),
	route: { method: "post", path: "/paid" },
}) {
	override async execute() {
		runs++;
		return { type: this.input.type, amount: this.input.amount };
	}
}
class ByTenant extends useCaseOf({
	name: "ByTenant",
	blueprint: blueprintOf((ctx) => ({ tenant: ctx.string })),
	response: blueprintOf((ctx) => ({ tenant: ctx.string })),
	route: { method: "post", path: "/paid/{tenant}" },
}) {
	override async execute() {
		return { tenant: this.input.tenant };
	}
}
const Hooks = commandOf({
	name: "Hooks",
	useCases: { paid: Paid, byTenant: ByTenant },
});
const Billing = outputOf({ name: "Billing", commands: [Hooks] });
const context = { output: { name: "Billing", statuses: Billing.statuses } };
const stripe: WebhookOptions = {
	scheme: "stripe",
	secret: { env: "CORE_WEBHOOK_SECRET" },
};

/** A request of a sink with `bytes`; `text` must not be called on a webhook route. */
function requestOf(
	body: string,
	headers: Record<string, string>,
	extra: Partial<HttpRequest> = {},
): HttpRequest & { reads: string[] } {
	const reads: string[] = [];
	const lower = Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
	);
	return {
		reads,
		param: () => undefined,
		query: () => ({}),
		header: (name) => lower[name],
		text: () => {
			reads.push("text");
			return body;
		},
		bytes: () => {
			reads.push("bytes");
			return encoder.encode(body);
		},
		...extra,
	};
}

const table = (options: HttpOptions, settings = {}) =>
	compileRoutes(Billing.operations, options, context, {
		source: "test",
		bytes: true,
		...settings,
	});
const paidRoute = (options: HttpOptions, settings = {}) =>
	table(options, settings).routes.find(
		(route) => route.operation.id === "Hooks.paid",
	) as NonNullable<ReturnType<typeof table>["routes"][number]>;

afterEach(() => {
	delete process.env.CORE_WEBHOOK_SECRET;
	runs = 0;
});

describe("webhooks in the core", () => {
	test("verifyWebhook checks a Stripe-style signature with Web Crypto (#329)", async () => {
		const body = '{"type":"paid","amount":1}';
		const header = await stripeHeader(body);
		const request = (value: string, sent = body) => ({
			header: (name: string) =>
				name === "stripe-signature" ? value : undefined,
			body: encoder.encode(sent),
		});
		expect(await verifyWebhook(stripe, [SECRET], request(header))).toBe(
			undefined,
		);
		expect(
			await verifyWebhook(stripe, [SECRET], request(header, `${body} `)),
		).toBe("mismatch");
		expect(
			await verifyWebhook(
				stripe,
				[SECRET],
				request(await stripeHeader(body, SECRET, now() - 301)),
			),
		).toBe("expired");
		expect(WEBHOOK_SCHEMES).toEqual([
			"stripe",
			"github",
			"standard-webhooks",
			"hmac-sha256",
		]);
		expect(signatureHeadersOf(stripe)).toEqual(["Stripe-Signature"]);
	});

	test("the module imports nothing of node, Bun or Buffer (#329)", async () => {
		const source = await Bun.file(
			new URL("./webhook.ts", import.meta.url),
		).text();
		expect(source).not.toMatch(/from\s+["']node:/);
		expect(source).not.toMatch(/\bBuffer\b/);
		expect(source).not.toMatch(/\bBun\./);
	});

	test("webhooks is an HTTP option, validated under the name of the sink (#329)", () => {
		expect(HTTP_OPTION_KEYS).toContain("webhooks");
		expect(httpOptionsIssue({ webhooks: { "Hooks.paid": stripe } }, "x")).toBe(
			undefined,
		);
		expect(
			httpOptionsIssue({ webhooks: [] } as unknown as HttpOptions, "x"),
		).toBe("Expected x.webhooks to be an object.");
		expect(
			httpOptionsIssue(
				{
					webhooks: { a: { scheme: "md5", secret: { env: "S" } } },
				} as unknown as HttpOptions,
				"fastify",
			),
		).toContain('fastify.webhooks["a"].scheme');
		expect(
			httpOptionsIssue(
				{ webhooks: { a: { scheme: "github" } } } as unknown as HttpOptions,
				"x",
			),
		).toContain('x.webhooks["a"].secret');
	});

	test("a webhook route on a sink whose requests have no bytes throws at build (#329)", () => {
		expect(() =>
			compileRoutes(
				Billing.operations,
				{ webhooks: { "Hooks.paid": stripe } },
				context,
				{ source: "plain" },
			),
		).toThrow(InvalidOutputStage);
		expect(() =>
			compileRoutes(
				Billing.operations,
				{ webhooks: { "Hooks.paid": stripe } },
				context,
				{ source: "plain" },
			),
		).toThrow('plain.webhooks["Hooks.paid"] needs the body as it was received');
	});

	test("SEC-37: a webhook route reads no input key from outside the body (#329)", () => {
		expect(() => table({ webhooks: { "Hooks.byTenant": stripe } })).toThrow(
			'test.webhooks["Hooks.byTenant"] reads the input keys "tenant" from the path',
		);
		expect(() => table({ webhooks: { "Hooks.nope": stripe } })).toThrow(
			'test.webhooks["Hooks.nope"] names no operation of the output.',
		);
		expect(() =>
			table({
				webhooks: { "Hooks.paid": stripe },
				route: { "Hooks.paid": { method: "get" } },
			}),
		).toThrow('is routed with "get", which has no body to sign');
	});

	test("verifies the bytes before anything is parsed, and never reads text (#329)", async () => {
		process.env.CORE_WEBHOOK_SECRET = SECRET;
		const route = paidRoute({
			webhooks: { "Hooks.paid": { ...stripe, unknownKeys: "strip" } },
		});
		const body = JSON.stringify({ id: "evt_1", type: "paid", amount: 3 });
		const good = requestOf(body, {
			"content-type": "application/json",
			"Stripe-Signature": await stripeHeader(body),
		});
		const ok = await route.handle(good);
		expect(ok.status).toBe(200);
		expect(JSON.parse(ok.body as string)).toEqual({ type: "paid", amount: 3 });
		expect(good.reads).toEqual(["bytes"]);

		const bad = requestOf(body, {
			"content-type": "application/json",
			"stripe-signature": await stripeHeader(body, "whsec_other"),
		});
		const refused = await route.handle(bad);
		expect(refused.status).toBe(401);
		expect(JSON.parse(refused.body as string).title).toBe(
			"InvalidWebhookSignature",
		);
		expect(bad.reads).toEqual(["bytes"]);
		expect(runs).toBe(1);
	});

	test("reads the secret from the bindings of the sink first, else process.env (#329)", async () => {
		const body = JSON.stringify({ type: "paid", amount: 1 });
		const signed = (secret: string) =>
			stripeHeader(body, secret).then((header) =>
				requestOf(body, {
					"content-type": "application/json",
					"stripe-signature": header,
				}),
			);
		const bound = paidRoute(
			{ webhooks: { "Hooks.paid": stripe } },
			{ bindings: () => ({ CORE_WEBHOOK_SECRET: "from-binding" }) },
		);
		expect((await bound.handle(await signed("from-binding"))).status).toBe(200);

		const unset = paidRoute({ webhooks: { "Hooks.paid": stripe } });
		const missing = await unset.handle(await signed(SECRET));
		expect(missing.status).toBe(500);
		expect(JSON.parse(missing.body as string)).toMatchObject({
			title: "WebhookSecretMissing",
			detail: "Internal error.",
		});
		process.env.CORE_WEBHOOK_SECRET = SECRET;
		expect((await unset.handle(await signed(SECRET))).status).toBe(200);
	});

	test("the exceptions are stable exports of @afora/core (#329)", () => {
		expect(
			new InvalidWebhookSignature({
				source: "t",
				details: { scheme: "stripe", reason: "expired" },
			}).message,
		).toBe("The webhook signature is missing, invalid or expired.");
		expect(
			new WebhookSecretMissing({ source: "t", details: { variables: ["A"] } })
				.message,
		).toBe("No webhook secret is set (A).");
	});

	test("the document lists the signature headers of a webhook route (#329)", () => {
		const served = table({
			webhooks: { "Hooks.paid": stripe },
			docs: { path: "/openapi.json", info: { title: "B", version: "1" } },
		}).docs?.handle();
		const document = JSON.parse(served?.body as string) as {
			paths: Record<string, Record<string, Record<string, unknown>>>;
		};
		const paid = document.paths["/paid"]?.post as {
			parameters: { name: string }[];
			"x-afora-webhook": unknown;
		};
		expect(paid.parameters.map((parameter) => parameter.name)).toEqual([
			"Stripe-Signature",
		]);
		expect(paid["x-afora-webhook"]).toEqual({ scheme: "stripe" });
		expect(served?.body).not.toContain("CORE_WEBHOOK_SECRET");
	});
});

describe("webhookOptionsIssue", () => {
	test("checks one webhook entry as http({ webhooks }) does (#316)", () => {
		const secret = { env: "WHSEC" };
		expect(
			webhookOptionsIssue({ scheme: "stripe", secret }, "w"),
		).toBeUndefined();
		expect(
			webhookOptionsIssue({ scheme: "stripe", secret, tolerance: -1 }, "w"),
		).toBe("Expected w.tolerance to be a whole number of seconds, 0 or more.");
		expect(webhookOptionsIssue({ scheme: "strype", secret }, "w")).toStartWith(
			"Expected w.scheme to be one of",
		);
		expect(webhookOptionsIssue({ scheme: "hmac-sha256", secret }, "w")).toBe(
			"Expected w.header to be a header name.",
		);
	});
});
