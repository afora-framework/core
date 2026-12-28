import { describe, expect, it } from "bun:test";
import { httpProviderContract } from "@afora/core/testing";
import type { AnyElysia } from "elysia";
import { elysia } from "../src/index";

const servers = new WeakMap<AnyElysia, ReturnType<typeof Bun.serve>>();

/** The app, listening on a free port. */
function listening(app: AnyElysia) {
	const server =
		servers.get(app) ?? Bun.serve({ port: 0, fetch: (r) => app.handle(r) });
	servers.set(app, server);
	return server;
}

httpProviderContract(
	"elysia",
	{
		sink: (options, hooks) => elysia(options, hooks),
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
