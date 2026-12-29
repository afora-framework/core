import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	resetApplication,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import type { MiddlewareHandler } from "hono";
import {
	type ExecutionContextLike,
	workerBindingsOf,
	workerOf,
} from "../src/index";

interface Env {
	readonly GREETINGS: { get(name: string): Promise<string> };
}

/** What a service makes of the binding and of the context of its request. */
interface Greeter {
	greet(name: string): Promise<string>;
}
const GreeterService = serviceOf<Greeter>("greeter");

class Greet extends useCaseOf({
	name: "Greet",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf((ctx) => ({ greeting: ctx.string })),
	route: { method: "get", path: "/greet/{name}" },
	dependencies: { greeter: GreeterService },
}) {
	override async execute() {
		return {
			greeting: await this.dependencies.greeter.greet(this.input.name),
		};
	}
}

const Api = commandOf({ name: "Api", useCases: { greet: Greet } });

/** The application, and what its service deferred. */
function build(middlewares: readonly MiddlewareHandler[] = []) {
	const deferred: string[] = [];
	const Http = outputOf({
		name: "Http",
		commands: [Api],
		pipe: [hono({}, { middlewares })],
	});
	const app = applicationOf({
		name: "workers-bindings",
		useCases: { Greet },
		commands: { Api },
		outputs: { Http },
		services: {
			greeter: (scope): Greeter => {
				const worker = workerBindingsOf<Env>(scope.native);
				return {
					greet: async (name) => {
						worker?.ctx.waitUntil(
							Promise.resolve().then(() => void deferred.push(name)),
						);
						return (await worker?.env.GREETINGS.get(name)) ?? "no worker";
					},
				};
			},
		},
	});
	return { api: app.outputs.Http.build(), deferred };
}

const envOf = (word: string): Env => ({
	GREETINGS: { get: async (name) => `${word}, ${name}` },
});

const contextOf = () => {
	const waited: Promise<unknown>[] = [];
	const ctx: ExecutionContextLike = {
		waitUntil: (promise) => void waited.push(promise),
	};
	return { ctx, waited };
};

const get = (path = "/greet/ana") => new Request(`https://example.com${path}`);

const greetingOf = async (response: Response) => {
	expect(response.status).toBe(200);
	return ((await response.json()) as { greeting: string }).greeting;
};

describe("workerBindingsOf", () => {
	afterEach(() => resetApplication());

	test("a service reads env.BINDING through scope.native (#337)", async () => {
		const worker = workerOf<Env>(build().api);
		const answers = await Promise.all([
			worker.fetch(get(), envOf("hello"), contextOf().ctx),
			worker.fetch(get(), envOf("hi"), contextOf().ctx),
		]);
		expect(await Promise.all(answers.map(greetingOf))).toEqual([
			"hello, ana",
			"hi, ana",
		]);
	});

	test("a service defers with ctx.waitUntil (#337)", async () => {
		const { api, deferred } = build();
		const { ctx, waited } = contextOf();
		await workerOf<Env>(api).fetch(get(), envOf("hello"), ctx);
		expect(waited).toHaveLength(1);
		await Promise.all(waited);
		expect(deferred).toEqual(["ana"]);
	});

	test("still found after a middleware replaces the request (#337)", async () => {
		let replaced = false;
		const { api } = build([
			async (c, next) => {
				c.req.raw = new Request(c.req.raw);
				replaced = true;
				await next();
			},
		]);
		const response = await workerOf<Env>(api).fetch(
			get(),
			envOf("hello"),
			contextOf().ctx,
		);
		expect(await greetingOf(response)).toBe("hello, ana");
		expect(replaced).toBe(true);
	});

	test("found from the request, the context, or what holds the request (#337)", async () => {
		const request = get();
		const env = { NAME: "notes" };
		const { ctx } = contextOf();
		let inside: unknown[] = [];
		await workerOf({
			fetch: () => {
				// `{ request }` is the shape of the context of Elysia.
				inside = [request, ctx, { request }].map((native) =>
					workerBindingsOf(native),
				);
				return new Response();
			},
		}).fetch(request, env, ctx);
		expect(inside).toHaveLength(3);
		for (const found of inside) {
			expect(found).toEqual({ request, env, ctx });
			expect(Object.isFrozen(found)).toBe(true);
		}
		expect(inside[0]).toBe(inside[1]);
		expect(inside[0]).toBe(inside[2]);
	});

	test("undefined outside a Worker (#337)", async () => {
		for (const native of [
			undefined,
			null,
			"request",
			{},
			get(),
			{ env: {}, req: { raw: get() } },
			{ request: get(), executionCtx: contextOf().ctx },
		]) {
			expect(workerBindingsOf(native)).toBeUndefined();
		}
		// The Hono app served without a Worker: its `executionCtx` throws.
		const response = await build().api.request("/greet/ana", {}, envOf("x"));
		expect(await greetingOf(response)).toBe("no worker");
	});
});
