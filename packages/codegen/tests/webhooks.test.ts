import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject } from "./project";

// An afora.json that declares `webhooks` is served by any HTTP sink, not
// only hono: the option belongs to every one of them (#329).

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});
afterEach(() => {
	delete process.env.CODEGEN_WEBHOOK_SECRET;
});

const FASTIFY = resolve(import.meta.dir, "../../fastify/src/index.ts");
const STAGES = [
	{ name: "fastify", module: FASTIFY, export: "fastify", kind: "sink" },
] as const;

const spec: Spec = {
	version: 1,
	name: "billing",
	output: { dir: "src/domain" },
	provider: "inMemory",
	useCases: {
		Received: {
			input: { fields: { type: "string", amount: "integer" } },
			response: { fields: { type: "string", amount: "integer" } },
			implementation: {
				steps: [{ return: { type: "$input.type", amount: "$input.amount" } }],
			},
		},
	},
	commands: { Payments: { useCases: { received: "Received" } } },
	outputs: {
		Api: {
			commands: ["Payments"],
			pipe: [
				{
					sink: "fastify",
					options: {
						webhooks: {
							"Payments.received": {
								scheme: "stripe",
								secret: { env: "CODEGEN_WEBHOOK_SECRET" },
								unknownKeys: "strip",
							},
						},
					},
				},
			],
		},
	},
} as unknown as Spec;

async function stripeHeader(body: string, secret: string) {
	const encoder = new TextEncoder();
	const t = Math.floor(Date.now() / 1000);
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
	return `t=${t},v1=${[...signature].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

// biome-ignore lint/suspicious/noExplicitAny: the generated application is loaded dynamically
type Any = any;

describe("webhooks under another sink", () => {
	test('an afora.json with webhooks under { "sink": "fastify" } validates, and the generated app verifies (#329)', async () => {
		expect(validateSpec(spec, {}, { stages: STAGES })).toEqual([]);
		const dir = await makeProject(generate(spec, {}, { stages: STAGES }));
		projects.push(dir);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const app = App.outputs.Api.build();
		process.env.CODEGEN_WEBHOOK_SECRET = "whsec_codegen";
		const body = JSON.stringify({ id: "evt_1", type: "paid", amount: 5 });
		const send = async (signature: string) =>
			app.inject({
				method: "POST",
				url: "/payments/received",
				headers: {
					"content-type": "application/json",
					"stripe-signature": signature,
				},
				payload: body,
			});
		const verified = await send(await stripeHeader(body, "whsec_codegen"));
		expect(verified.statusCode).toBe(200);
		expect(verified.json()).toEqual({ type: "paid", amount: 5 });
		const refused = await send(await stripeHeader(body, "whsec_other"));
		expect(refused.statusCode).toBe(401);
		expect(refused.json().title).toBe("InvalidWebhookSignature");
		await app.close();
	});
});
