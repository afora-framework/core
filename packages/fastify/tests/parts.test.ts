import { describe, expect, test } from "bun:test";
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { fastify } from "../src/index";

class Tell extends useCaseOf({
	name: "Tell",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ total: ctx.integer })),
	parts: blueprintOf((ctx) => ({ n: ctx.integer })),
	route: { method: "post", path: "/tell" },
}) {
	override async *execute() {
		yield { n: 1 };
		return { total: 1 };
	}
}
const Parts = commandOf({ name: "Parts", useCases: { tell: Tell } });

describe("fastify and an operation with parts", () => {
	test("keeps what a middleware varies on beside Accept (#675)", async () => {
		const app = outputOf({
			name: "Api",
			commands: [Parts],
			pipe: [
				fastify(
					{},
					{
						middlewares: [
							(_request, reply, done) => {
								reply.header("vary", "Origin");
								done();
							},
						],
					},
				),
			],
		}).build();
		const address = await app.listen({ port: 0, host: "127.0.0.1" });
		for (const accept of ["application/json", "text/event-stream"]) {
			const response = await fetch(`${address}/tell`, {
				method: "POST",
				headers: {
					accept,
					origin: "http://a.test",
					"content-type": "application/json",
				},
				body: "{}",
			});
			const vary = (response.headers.get("vary") ?? "")
				.split(",")
				.map((name) => name.trim());
			expect(vary).toContain("Origin");
			expect(vary).toContain("Accept");
			await response.text();
		}
		app.server.closeAllConnections();
		await app.close();
	});
});
