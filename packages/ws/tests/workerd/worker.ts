/**
 * The Worker the workerd harness runs: the one of the recipe, whose object
 * also runs `hubContract` with a small runner. One hub of the kit is the
 * object's own; the other publishes through the binding, as a Worker does.
 */
import type { WsHub } from "@afora/ws";
import { type HubContractSocket, hubContract } from "@afora/ws/testing";
import { object, realtime } from "../recipes/durable/realtime";
import { Realtime as Recipe } from "../recipes/durable/worker";

function pairSocket(): HubContractSocket {
	const { 0: client, 1: server } = new WebSocketPair();
	const received: string[] = [];
	server.accept();
	client.accept();
	client.addEventListener("message", (event) => {
		received.push(String(event.data));
	});
	return { socket: server, received, drop: () => server.close() };
}

export class Realtime extends Recipe {
	async kit() {
		const cases: { name: string; body: () => unknown }[] = [];
		const { hub } = this;
		const peer: WsHub = {
			subscribe: hub.subscribe,
			unsubscribe: hub.unsubscribe,
			size: hub.size,
			publish: realtime.publish,
		};
		hubContract(
			{
				describe: (_name, body) => body(),
				it: (name, body) => cases.push({ name, body }),
			},
			{ processes: "many", create: () => ({ hub, peer, socket: pairSocket }) },
		);
		const results: { name: string; error?: string }[] = [];
		for (const { name, body } of cases) {
			try {
				await body();
				results.push({ name });
			} catch (error) {
				results.push({ name, error: String(error) });
			}
		}
		return results;
	}
}

export default {
	async fetch(request: Request) {
		return new URL(request.url).pathname === "/kit"
			? Response.json(await object().kit())
			: object().fetch(request);
	},
};
