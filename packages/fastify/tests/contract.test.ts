import { describe, expect, it } from "bun:test";
import { httpProviderContract } from "@afora/core/testing";
import type { FastifyInstance } from "fastify";
import { fastify } from "../src/index";

const addresses = new WeakMap<FastifyInstance, Promise<string>>();

/** The address of the app, listening on a free port. */
function listening(app: FastifyInstance): Promise<string> {
	const address =
		addresses.get(app) ?? app.listen({ port: 0, host: "127.0.0.1" });
	addresses.set(app, address);
	return address;
}

httpProviderContract(
	"fastify",
	{
		sink: (options, hooks) => fastify(options, hooks),
		fetch: async (app, request) => {
			const url = new URL(request.url);
			return fetch(`${await listening(app)}${url.pathname}${url.search}`, {
				method: request.method,
				headers: request.headers,
				signal: request.signal,
				...(request.body
					? { body: new Uint8Array(await request.arrayBuffer()) }
					: {}),
			});
		},
		close: async (app) => {
			app.server.closeAllConnections();
			await app.close();
		},
		streams: true,
	},
	{ describe, it, expect },
);
