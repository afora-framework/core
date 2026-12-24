import { describe, expect, test } from "bun:test";
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { stageDescriptionOf } from "@afora/core/adapters";
import Fastify from "fastify";
import { type FastifyHooks, type FastifyOptions, fastify } from "../src/index";

class Whoami extends useCaseOf({
	name: "Whoami",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ tenant: ctx.optional.string })),
	context: blueprintOf((ctx) => ({ tenant: ctx.optional.string })),
	route: { method: "get", path: "/whoami" },
}) {
	override async execute() {
		return { tenant: this.context.tenant };
	}
}
class Note extends useCaseOf({
	name: "Note",
	blueprint: blueprintOf((ctx) => ({ text: ctx.optional.string })),
	response: blueprintOf((ctx) => ({ text: ctx.optional.string })),
	route: { method: "post", path: "/api/note" },
}) {
	override async execute() {
		return { text: this.input.text };
	}
}
const Api = commandOf({
	name: "Api",
	useCases: { whoami: Whoami, note: Note },
});
const build = (options: FastifyOptions = {}, hooks?: FastifyHooks) =>
	outputOf({
		name: "Api",
		commands: [Api],
		pipe: [fastify(options, hooks)],
	}).build();

describe("fastify sink: hooks", () => {
	test("middlewares are onRequest hooks, and may answer", async () => {
		const order: string[] = [];
		const app = build(
			{ context: { variables: { tenant: "tenant" } } },
			{
				middlewares: [
					async (request) => {
						order.push("first");
						(request as unknown as { tenant: string }).tenant = "acme";
					},
					async (request, reply) => {
						order.push("second");
						if (request.headers["x-block"]) {
							return reply.code(429).send("blocked");
						}
					},
				],
			},
		);
		const served = await app.inject({ method: "GET", url: "/whoami" });
		expect(served.json()).toEqual({ tenant: "acme" });
		expect(order).toEqual(["first", "second"]);
		const blocked = await app.inject({
			method: "GET",
			url: "/whoami",
			headers: { "x-block": "1" },
		});
		expect(blocked.statusCode).toBe(429);
		await app.close();
	});

	test("routes can be added to an instance, which keeps its handlers and parsers", async () => {
		const mine = Fastify();
		mine.post("/echo", (request) => ({ got: request.body }));
		mine.setNotFoundHandler((_request, reply) => reply.code(404).send("mine"));
		const app = build({}, { app: mine });
		expect(app).toBe(mine);
		expect(
			(await app.inject({ method: "GET", url: "/whoami" })).statusCode,
		).toBe(200);
		expect((await app.inject({ method: "GET", url: "/nowhere" })).body).toBe(
			"mine",
		);
		const echoed = await app.inject({
			method: "POST",
			url: "/echo",
			payload: { a: 1 },
		});
		expect(echoed.json()).toEqual({ got: { a: 1 } });
		await app.close();
	});

	test("a request Fastify cannot read is a problem with its own status", async () => {
		const app = build();
		const json = { "content-type": "application/json" };
		const send = async (headers: Record<string, string>, payload: string) => {
			const { statusCode, body } = await app.inject({
				method: "POST",
				url: "/api/note",
				headers,
				payload,
			});
			const { title, status, detail } = JSON.parse(body);
			expect(status).toBe(statusCode);
			return { statusCode, title, detail };
		};
		expect(await send(json, "x".repeat(2_000_000))).toEqual({
			statusCode: 413,
			title: "RequestBodyTooLarge",
			detail: "The request body is larger than the server takes.",
		});
		expect(await send({ "content-type": "xx" }, "{}")).toEqual({
			statusCode: 415,
			title: "UnsupportedMediaType",
			detail: "The content-type of the request is not a media type.",
		});
		expect(await send({ ...json, "content-length": "9" }, "{}")).toEqual({
			statusCode: 400,
			title: "InvalidRequestBody",
			detail:
				"The request body does not have the length of its content-length.",
		});
		await app.close();
	});

	test("an error of a hook that looks like one of Fastify stays a masked 500", async () => {
		const app = build(
			{},
			{
				middlewares: [
					async () => {
						throw Object.assign(new Error("private detail"), {
							name: "FastifyError",
							code: "FST_ERR_CTP_BODY_TOO_LARGE",
							statusCode: 413,
							status: 413,
							expose: true,
						});
					},
				],
			},
		);
		const answer = await app.inject({ method: "GET", url: "/whoami" });
		expect(answer.statusCode).toBe(500);
		expect(answer.body).not.toContain("private detail");
		await app.close();
	});

	test("options are checked, and hooks are not described", () => {
		expect(() => fastify({ nope: true } as never)).toThrow();
		expect(() => fastify({ basePath: 1 } as never)).toThrow();
		expect(stageDescriptionOf(fastify({ basePath: "/api" }, {}))).toEqual({
			kind: "sink",
			name: "fastify",
			options: { basePath: "/api" },
		});
	});
});

describe("fastify sink: contracts (#311)", () => {
	test("serves the contracts with the option, and 404 without it (#311)", async () => {
		const served = await build({ contracts: {} }).inject({
			method: "GET",
			url: "/.afora/contracts",
		});
		expect(served.statusCode).toBe(200);
		const document = served.json();
		expect(document.version).toBe(1);
		expect(document.useCases.Whoami.route).toEqual({
			method: "get",
			path: "/whoami",
		});
		const absent = await build().inject({
			method: "GET",
			url: "/.afora/contracts",
		});
		expect(absent.statusCode).toBe(404);
	});
});
