/** A hub over the topics of `Bun.serve`, as the README gives it. */
import type { WsHub } from "@afora/ws";
import type { Server, ServerWebSocket } from "bun";

export function bunHub<Data>(server: () => Server<Data>): WsHub {
	return {
		subscribe: (topic, socket) =>
			(socket as ServerWebSocket<Data>).subscribe(topic),
		unsubscribe: (topic, socket) =>
			(socket as ServerWebSocket<Data>).unsubscribe(topic),
		size: (topic) => server().subscriberCount(topic),
		publish(topic, event) {
			server().publish(topic, JSON.stringify({ topic, event }));
		},
	};
}
