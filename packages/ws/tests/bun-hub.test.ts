import { describe, it } from "bun:test";
import type { WsHub } from "../src/index";
import { type HubContractSocket, hubContract } from "../src/testing";
import { bunHub } from "./recipes/bun-hub";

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
