import { describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { express } from "../src/index";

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

describe("express and an operation with parts", () => {
	test("keeps what a middleware varies on beside Accept (#675)", async () => {
		const app = outputOf({
			name: "Api",
			commands: [Parts],
			pipe: [
				express(
					{},
					{
						middlewares: [
							(_request, response, next) => {
								response.vary("Origin");
								next();
							},
						],
					},
				),
			],
		}).build();
		const server = app.listen(0);
		await new Promise((resolve) => server.once("listening", resolve));
		const { port } = server.address() as AddressInfo;
		for (const accept of ["application/json", "text/event-stream"]) {
			const response = await fetch(`http://127.0.0.1:${port}/tell`, {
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
		server.closeAllConnections();
		server.close();
	});
});
