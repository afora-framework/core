import { describe, expect, it, test } from "bun:test";
import type { WsHub } from "../src/index";
import { type HubContractSocket, hubContract } from "../src/testing";
import { bunHub } from "./recipes/bun-hub";
import { office, until } from "./rooms-fixture";

// The recipe of the README on a real server: every socket of the kit is a
// WebSocket client, and the hub is given the server's side of it.
hubContract(
	{ describe, it },
	{
		name: "Bun's server.publish",
		create() {
			const opened = new Map<string, (socket: WsSocketOf) => void>();
			type WsSocketOf = import("bun").ServerWebSocket<{ id: string }>;
			const server: import("bun").Server<{ id: string }> = Bun.serve<{
				id: string;
			}>({
				port: 0,
				fetch(request, server) {
					const id = new URL(request.url).pathname;
					if (server.upgrade(request, { data: { id } })) return undefined;
					return new Response("Upgrade required", { status: 426 });
				},
				websocket: {
					open: (socket) => opened.get(socket.data.id)?.(socket),
					message() {},
				},
			});
			const hub: WsHub = bunHub(() => server);
			let count = 0;
			return {
				hub,
				async socket(): Promise<HubContractSocket> {
					const id = `/${count++}`;
					const accepted = new Promise<WsSocketOf>((resolve) =>
						opened.set(id, resolve),
					);
					const client = new WebSocket(`ws://localhost:${server.port}${id}`);
					const received: string[] = [];
					client.addEventListener("message", (event) => {
						received.push(String(event.data));
					});
					return {
						socket: await accepted,
						received,
						drop: () => client.terminate(),
					};
				},
				close: () => server.stop(true),
			};
		},
	},
);

test("rooms work over the hub of Bun's server.publish (#672)", async () => {
	const server = Bun.serve({
		port: 0,
		fetch: () => new Response(),
		websocket: { message() {} },
	});
	const app = office({ hub: bunHub(() => server) });
	const [one, two] = [app.connect(), app.connect()];
	expect(await one.ask({ join: "lobby" })).toMatchObject({ count: 1 });
	const { you } = await two.ask({ join: "lobby" });
	await until(() => one.pushes("lobby").length === 1);
	expect(one.pushes("lobby")[0]).toMatchObject({ joined: [{ id: you }] });
	expect(await app.rooms.count("lobby")).toBe(2);
	server.stop(true);
});
