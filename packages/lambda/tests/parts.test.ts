import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { hono } from "@afora/hono";
import { type LambdaEvent, lambdaHandler } from "../src/index";

const event = async (): Promise<LambdaEvent> =>
	Bun.file(
		join(import.meta.dir, "fixtures", "apigw-v2", "create-note.json"),
	).json();

describe("lambdaHandler and an operation with parts", () => {
	test("answers the final value to a client that accepts a stream (#675)", async () => {
		let made = 0;
		class Tell extends useCaseOf({
			name: "Tell",
			blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
			response: blueprintOf((ctx) => ({ total: ctx.integer })),
			parts: blueprintOf((ctx) => ({ n: ctx.integer })),
			route: { method: "post", path: "/notes" },
		}) {
			override async *execute() {
				made++;
				yield { n: 1 };
				return { total: 1 };
			}
		}
		const Parts = commandOf({ name: "Parts", useCases: { tell: Tell } });
		const app = outputOf({
			name: "Api",
			commands: [Parts],
			pipe: [hono()],
		}).build();
		const given = (await event()) as unknown as {
			headers: Record<string, string>;
			body: string;
		};
		given.headers.accept = "text/event-stream";
		given.body = JSON.stringify({ title: "t" });
		const result = await lambdaHandler(app)(given as unknown as LambdaEvent, {
			awsRequestId: "0b6f1a52-6c1e-4c3f-9f0a-000000000001",
			functionName: "afora-lambda",
			getRemainingTimeInMillis: () => 3000,
		});
		expect(result.statusCode).toBe(200);
		expect(JSON.parse(result.body)).toEqual({ total: 1 });
		expect(made).toBe(1);
	});
});
