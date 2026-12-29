/** What `workerOf` accepts, checked by the `typecheck` of the package. */
import { expect, test } from "bun:test";
import { outputOf } from "@afora/core";
import { elysia } from "@afora/elysia";
import { hono } from "@afora/hono";
import { Elysia } from "elysia";
import { Hono } from "hono";
import { workerOf } from "../src/index";

test("an inline app has its ctx, and Hono and Elysia are accepted (#337)", () => {
	interface Env {
		readonly NAME: string;
	}
	const inline = workerOf({
		fetch(_request, _env, ctx) {
			ctx.waitUntil(Promise.resolve());
			return new Response();
		},
	});
	const typed = workerOf<Env>({
		fetch(_request, env, ctx) {
			ctx.waitUntil(Promise.resolve(env.NAME));
			return new Response();
		},
	});
	const workers = [
		inline,
		typed,
		workerOf(new Hono()),
		workerOf(new Hono<{ Bindings: Env }>()),
		workerOf(outputOf({ name: "Hono", commands: [], pipe: [hono()] }).build()),
		workerOf(
			outputOf({
				name: "Elysia",
				commands: [],
				pipe: [elysia({}, { app: new Elysia({ precompile: true }) })],
			}).build(),
		),
		workerOf(new Elysia()),
		workerOf({ fetch: (request: Request) => new Response(request.url) }),
	];
	for (const worker of workers) expect(worker.fetch).toBeFunction();
});

// Never called: what the types refuse.
export const refused = () => {
	// @ts-expect-error `fetch` answers a `Response`.
	workerOf({ fetch: () => "no" });
};
