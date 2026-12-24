import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { stageDescriptionOf } from "@afora/core/adapters";
import createExpress, { type Express } from "express";
import { type ExpressHooks, type ExpressOptions, express } from "../src/index";

class Whoami extends useCaseOf({
	name: "Whoami",
	blueprint: blueprintOf((ctx) => ({ note: ctx.optional.string })),
	response: blueprintOf((ctx) => ({
		tenant: ctx.optional.string,
		note: ctx.optional.string,
	})),
	context: blueprintOf((ctx) => ({ tenant: ctx.optional.string })),
	route: { method: "post", path: "/whoami" },
}) {
	override async execute() {
		return { tenant: this.context.tenant, note: this.input.note };
	}
}
class ReadNote extends useCaseOf({
	name: "ReadNote",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
	response: blueprintOf((ctx) => ({ slug: ctx.string })),
	route: { method: "get", path: "/notes/{slug}" },
}) {
	override async execute() {
		return { slug: this.input.slug };
	}
}
const Api = commandOf({
	name: "Api",
	useCases: { whoami: Whoami, read: ReadNote },
});
const build = (options: ExpressOptions = {}, hooks?: ExpressHooks) =>
	outputOf({
		name: "Api",
		commands: [Api],
		pipe: [express(options, hooks)],
	}).build();

const open: Server[] = [];
afterEach(() => {
	for (const server of open.splice(0)) server.close();
});
async function call(
	app: Express,
	path: string,
	init: RequestInit = { method: "POST" },
) {
	const server = await new Promise<Server>((resolve) => {
		const listening = app.listen(0, () => resolve(listening));
	});
	open.push(server);
	const { port } = server.address() as AddressInfo;
	return fetch(`http://127.0.0.1:${port}${path}`, init);
}

class Upload extends useCaseOf({
	name: "Upload",
	blueprint: blueprintOf((ctx) => ({ file: ctx.file })),
	response: blueprintOf((ctx) => ({ size: ctx.integer })),
	route: { method: "post", path: "/upload" },
}) {
	override async execute() {
		return { size: this.input.file.size };
	}
}

describe("express sink: a multipart body", () => {
	const app = (parser?: ReturnType<typeof createExpress.text>) => {
		const mine = createExpress();
		if (parser) mine.use(parser);
		return outputOf({
			name: "Media",
			commands: [commandOf({ name: "Media", useCases: { upload: Upload } })],
			pipe: [express({}, { app: mine })],
		}).build();
	};
	const body = () => {
		const form = new FormData();
		form.append("file", new File(["abc"], "a.txt", { type: "text/plain" }));
		return form;
	};

	test("is read from the stream, or from the bytes of express.raw()", async () => {
		for (const parser of [undefined, createExpress.raw({ type: "*/*" })]) {
			const served = await call(app(parser), "/upload", {
				method: "POST",
				body: body(),
			});
			expect(served.status).toBe(200);
			expect(await served.json()).toEqual({ size: 3 });
		}
	});

	test("already read by another parser is a 500 MultipartBodyAlreadyRead", async () => {
		const served = await call(
			app(createExpress.text({ type: "*/*" })),
			"/upload",
			{
				method: "POST",
				body: body(),
			},
		);
		expect(served.status).toBe(500);
		expect(((await served.json()) as { title: string }).title).toBe(
			"MultipartBodyAlreadyRead",
		);
	});
});

describe("express sink: a webhook body", () => {
	const github = "x-hub-signature-256";
	const signed = async (body: string) => {
		const key = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode("express-secret"),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const signature = new Uint8Array(
			await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
		);
		return `sha256=${[...signature].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
	};
	const app = (
		parser?: ReturnType<typeof createExpress.json>,
		options: ExpressOptions = {},
		own = true,
	) => {
		const mine = createExpress();
		if (parser) mine.use(parser);
		return outputOf({
			name: "Api",
			commands: [Api],
			pipe: [
				express(
					{
						...options,
						webhooks: {
							"Api.whoami": {
								scheme: "github",
								secret: { env: "EXPRESS_WEBHOOK_SECRET" },
							},
						},
					},
					own ? { app: mine } : {},
				),
			],
		}).build();
	};
	afterEach(() => {
		delete process.env.EXPRESS_WEBHOOK_SECRET;
	});
	const large = (size: number) =>
		JSON.stringify({ note: "x".repeat(size - 12) });

	test("a signed body of 150 KB is verified and served (#329)", async () => {
		process.env.EXPRESS_WEBHOOK_SECRET = "express-secret";
		const body = large(150 * 1024);
		for (const own of [true, false]) {
			const served = await call(app(undefined, {}, own), "/whoami", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					[github]: await signed(body),
				},
				body,
			});
			expect(served.status).toBe(200);
		}
	});

	test("a body over bodyLimit is a 413 problem, with or without an app of its own (#329)", async () => {
		process.env.EXPRESS_WEBHOOK_SECRET = "express-secret";
		for (const [size, options] of [
			[2 * 1024 * 1024, {}],
			[4096, { bodyLimit: 1024 }],
		] as const) {
			const body = large(size);
			for (const own of [true, false]) {
				const served = await call(app(undefined, options, own), "/whoami", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						[github]: await signed(body),
					},
					body,
				});
				expect(served.status).toBe(413);
				expect(served.headers.get("content-type")).toBe(
					"application/problem+json",
				);
				expect(((await served.json()) as { title: string }).title).toBe(
					"RequestBodyTooLarge",
				);
			}
		}
	});

	test("bodyLimit is validated when the stage is made (#329)", () => {
		for (const bodyLimit of [0, 1.5, "1mb"]) {
			expect(() => express({ bodyLimit } as unknown as ExpressOptions)).toThrow(
				"express.bodyLimit",
			);
		}
		expect(() => express({ bodyLimit: 2048 })).not.toThrow();
	});

	test("is verified from the bytes as sent, kept by express.raw() or read from the stream (#329)", async () => {
		process.env.EXPRESS_WEBHOOK_SECRET = "express-secret";
		const body = '{ "note":  "spaced as sent" }';
		for (const parser of [undefined, createExpress.raw({ type: "*/*" })]) {
			const served = await call(app(parser), "/whoami", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					[github]: await signed(body),
				},
				body,
			});
			expect(served.status).toBe(200);
			expect(await served.json()).toEqual({ note: "spaced as sent" });
		}
	});

	test("already parsed by express.json() is a 500 RawBodyAlreadyRead, never verified re-serialized (#329)", async () => {
		process.env.EXPRESS_WEBHOOK_SECRET = "express-secret";
		const body = '{"note":"n"}';
		const served = await call(app(createExpress.json()), "/whoami", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				[github]: await signed(body),
			},
			body,
		});
		expect(served.status).toBe(500);
		expect(((await served.json()) as { title: string }).title).toBe(
			"RawBodyAlreadyRead",
		);
	});
});

describe("express sink: hooks", () => {
	test("middlewares run before the routes, and may answer", async () => {
		const order: string[] = [];
		const app = build(
			{ context: { variables: { tenant: "tenant" } } },
			{
				middlewares: [
					(_request, response, next) => {
						order.push("first");
						response.locals.tenant = "acme";
						next();
					},
					(request, response, next) => {
						order.push("second");
						if (request.get("x-block")) response.status(429).end("blocked");
						else next();
					},
				],
			},
		);
		const served = await call(app, "/whoami");
		expect(await served.json()).toEqual({ tenant: "acme" });
		expect(order).toEqual(["first", "second"]);
		const blocked = await call(app, "/whoami", {
			method: "POST",
			headers: { "x-block": "1" },
		});
		expect(blocked.status).toBe(429);
	});

	test("routes can be added to an app, behind its own parser and handlers", async () => {
		const mine = createExpress();
		mine.use(createExpress.json());
		mine.get("/health", (_request, response) => {
			response.end("ok");
		});
		const app = build({}, { app: mine });
		expect(app).toBe(mine);
		mine.use((_request, response) => {
			response.status(404).end("mine");
		});
		expect(await (await call(app, "/health", {})).text()).toBe("ok");
		expect(await (await call(app, "/nowhere", {})).text()).toBe("mine");
		const parsed = await call(app, "/whoami", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ note: "n" }),
		});
		expect(await parsed.json()).toEqual({ note: "n" });
	});

	test("a path that is not valid percent-encoded text is a 400 problem", async () => {
		const answer = await call(build(), "/notes/%E0%A4%A", {});
		expect(answer.status).toBe(400);
		expect(await answer.json()).toEqual({
			layer: "output",
			type: "urn:afora:exception:InvalidRequestPath",
			title: "InvalidRequestPath",
			status: 400,
			detail: "The path of the request is not valid percent-encoded text.",
		});
	});

	test("an error of a middleware that looks like one of Express stays a masked 500", async () => {
		const like = { status: 400, statusCode: 400, expose: true };
		for (const error of [
			Object.assign(new Error("private detail"), like, { name: "URIError" }),
			new URIError("private detail"),
		]) {
			const app = build(
				{},
				{ middlewares: [(_request, _response, next) => next(error)] },
			);
			const answer = await call(app, "/notes/a", {});
			expect(answer.status).toBe(500);
			expect(await answer.text()).not.toContain("private detail");
		}
	});

	test("options are checked, and hooks are not described", () => {
		expect(() => express({ nope: true } as never)).toThrow();
		expect(() => express({ basePath: 1 } as never)).toThrow();
		expect(stageDescriptionOf(express({ basePath: "/api" }, {}))).toEqual({
			kind: "sink",
			name: "express",
			options: { basePath: "/api" },
		});
	});
});

describe("express sink: contracts (#311)", () => {
	test("serves the contracts with the option, and 404 without it (#311)", async () => {
		const served = await call(build({ contracts: {} }), "/.afora/contracts", {
			method: "GET",
		});
		expect(served.status).toBe(200);
		const document = (await served.json()) as {
			version: number;
			useCases: Record<string, { route: unknown }>;
		};
		expect(document.version).toBe(1);
		expect(document.useCases.Whoami?.route).toEqual({
			method: "post",
			path: "/whoami",
		});
		const absent = await call(build(), "/.afora/contracts", { method: "GET" });
		expect(absent.status).toBe(404);
	});
});
