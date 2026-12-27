import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { elysia } from "../../elysia/src/index";
import { express } from "../../express/src/index";
import { fastify } from "../../fastify/src/index";
import { hono } from "../../hono/src/index";
import { sseCases } from "./sse-cases";

// #674: one behavior behind each provider of HTTP, on a real server of each.

const local = (port: number | undefined) => `http://127.0.0.1:${port}`;

sseCases("hono", {
	sink: (options) => hono(options),
	serve: async (app) => {
		const { fetch } = app as { fetch(request: Request): Response };
		const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch });
		return { url: local(server.port), close: () => server.stop(true) };
	},
});

sseCases("elysia", {
	sink: (options) => elysia(options),
	serve: async (app) => {
		const { fetch } = app as { fetch(request: Request): Response };
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: (request) => fetch(request),
		});
		return { url: local(server.port), close: () => server.stop(true) };
	},
});

sseCases("express", {
	sink: (options) => express(options),
	serve: async (app) => {
		const { listen } = app as {
			listen(port: number, host: string, ready: () => void): Server;
		};
		const server = await new Promise<Server>((resolve) => {
			const made: Server = listen.call(app, 0, "127.0.0.1", () =>
				resolve(made),
			);
		});
		return {
			url: local((server.address() as AddressInfo).port),
			close: () => {
				server.closeAllConnections();
				server.close();
			},
		};
	},
});

sseCases("fastify", {
	sink: (options) => fastify(options),
	serve: async (app) => {
		const instance = app as {
			listen(options: object): Promise<string>;
			server: Server;
			close(): Promise<void>;
		};
		return {
			url: await instance.listen({ port: 0, host: "127.0.0.1" }),
			close: () => {
				instance.server.closeAllConnections();
				return instance.close();
			},
		};
	},
});
