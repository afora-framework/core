/** A hub over the topics of `Bun.serve`, as the README gives it. */
import { type WsHub, type WsSocket, wsHub } from "@afora/ws";
import type { Server, ServerWebSocket } from "bun";

export function bunHub<Data>(server: () => Server<Data>): WsHub {
	/** What is no socket of Bun.serve: rooms, live queries and streams. */
	const others = wsHub();
	const isSocket = (socket: WsSocket): socket is ServerWebSocket<Data> =>
		"subscribe" in socket;
	return {
		subscribe(topic, socket) {
			if (isSocket(socket)) socket.subscribe(topic);
			else others.subscribe(topic, socket);
		},
		unsubscribe(topic, socket) {
			if (isSocket(socket)) socket.unsubscribe(topic);
			else others.unsubscribe(topic, socket);
		},
		size: (topic) => server().subscriberCount(topic) + others.size(topic),
		publish(topic, event) {
			void others.publish(topic, event);
			server().publish(topic, JSON.stringify({ topic, event }));
		},
	};
}
