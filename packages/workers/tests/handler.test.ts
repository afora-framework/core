import { describe, expect, test } from "bun:test";
import { Exception, ExceptionLayers } from "@afora/core";
import {
	type ExecutionContextLike,
	InvalidWorkerOptions,
	workerOf,
} from "../src/index";

const context = (): ExecutionContextLike => ({ waitUntil: () => {} });

describe("workerOf", () => {
	test("hands request, env and ctx to the app (#337)", async () => {
		const seen: unknown[][] = [];
		const worker = workerOf({
			fetch(...args) {
				seen.push(args);
				return new Response("ok", { status: 201 });
			},
		});
		const request = new Request("https://example.com/notes");
		const env = { NAME: "notes", BUCKET: {} };
		const ctx = context();

		const response = await worker.fetch(request, env, ctx);

		expect(response.status).toBe(201);
		expect(await response.text()).toBe("ok");
		expect(seen).toHaveLength(1);
		const [first = []] = seen;
		expect(first[0]).toBe(request);
		expect(first[1]).toBe(env);
		expect(first[2]).toBe(ctx);
	});

	// The type of this one is checked by `bun check`.
	test("takes an app whose context is optional and wider, as Hono's (#337)", async () => {
		interface Wider extends ExecutionContextLike {
			passThroughOnException(): void;
			props: unknown;
		}
		const hono: {
			fetch: (request: Request, env?: unknown, ctx?: Wider) => Response;
		} = { fetch: () => new Response("ok") };
		const response = await workerOf(hono).fetch(
			new Request("https://example.com/"),
			{},
			context(),
		);
		expect(response.status).toBe(200);
	});

	test("refuses bad options (#337)", () => {
		const app = { fetch: () => new Response() };
		const refused = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				expect(error).toBeInstanceOf(Exception);
				expect((error as Exception).is(InvalidWorkerOptions)).toBe(true);
				expect((error as Exception).layer).toBe(ExceptionLayers.Output);
				return;
			}
			throw new Error("did not throw");
		};
		refused(() => workerOf({} as never));
		refused(() => workerOf(undefined as never));
		for (const startTimeoutMs of [
			0,
			-1,
			1.5,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			2_147_483_648,
			"5" as never,
		]) {
			refused(() => workerOf(app, { startTimeoutMs }));
		}
		for (const startTimeoutMs of [1, 2_147_483_647]) {
			expect(() => workerOf(app, { startTimeoutMs })).not.toThrow();
		}
	});
});
