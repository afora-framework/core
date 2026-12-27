/** The Durable Object of the recipe, which holds the sockets, as the README gives it. */
import { DurableObject } from "cloudflare:workers";
import type { PublishedEvent } from "@afora/core";
import { wsHub } from "@afora/ws";
import { App } from "./app";
import { object } from "./realtime";

const endpoint = App.outputs.Live.build();

export class Realtime extends DurableObject {
	readonly hub = wsHub();

	override async fetch(request: Request) {
		const values = { "x-user": request.headers.get("x-user") ?? undefined };
		const { 0: client, 1: server } = new WebSocketPair();
		server.accept();
		const session = endpoint.session(server, { hub: this.hub, values });
		server.addEventListener("message", (event) => session.message(event.data));
		server.addEventListener("close", () => session.close());
		return new Response(null, { status: 101, webSocket: client });
	}

	publish(topic: string, event: PublishedEvent) {
		this.hub.publish(topic, event);
	}
}

export default { fetch: (request: Request) => object().fetch(request) };
