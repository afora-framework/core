import { describe, expect, it } from "bun:test";
import { httpProviderContract } from "@afora/core/testing";
import type { Hono } from "hono";
import { hono } from "../src/index";

const servers = new WeakMap<Hono, ReturnType<typeof Bun.serve>>();

/** The app, listening on a free port. */
function listening(app: Hono) {
	const server =
		servers.get(app) ?? Bun.serve({ port: 0, fetch: (r) => app.fetch(r) });
	servers.set(app, server);
	return server;
}

httpProviderContract(
	"hono",
	{
		sink: (options, hooks) => hono(options, hooks),
		fetch: (app, request) => {
			const url = new URL(request.url);
			return fetch(
				new URL(`${url.pathname}${url.search}`, listening(app).url),
				request,
			);
		},
		close: async (app) => {
			await servers.get(app)?.stop(true);
		},
		streams: true,
	},
	{ describe, it, expect },
);
