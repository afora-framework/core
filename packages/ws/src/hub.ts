import type { IEventPublisher, PublishedEvent } from "@afora/core";
import type { PublishedDelivery } from "@afora/core/experimental";
import { after } from "./timer";

/** How long what follows a hub waits for it to hear the other processes. */
const READY_MS = 2000;

/**
 * What a hub sends the events of a topic to, as text: a WebSocket of any
 * runtime has `send`, and so can anything else that follows a topic.
 */
export interface WsSocket {
	send(text: string): void;
}

/**
 * Who is subscribed to which topic, and an `IEventPublisher`: declared under
 * a key in `applicationOf({ publishers })`, the events `publishEvents` gives
 * it reach the sockets subscribed to their topic.
 */
export interface WsHub extends IEventPublisher {
	subscribe(topic: string, socket: WsSocket): void;
	unsubscribe(topic: string, socket: WsSocket): void;
	/** How many sockets (and streams) of this process are subscribed to `topic`. */
	size(topic: string): number;
	/** `delivery` is what an outbox gives (`outboxEvents`): its id goes with the event. */
	publish(
		topic: string,
		event: PublishedEvent,
		delivery?: PublishedDelivery,
	): void | Promise<void>;
}

/**
 * A hub in memory: it reaches the sockets of this process (or Workers
 * isolate) only. `publish` sends `{ topic, event }` as JSON to each socket
 * subscribed to the topic, with the id of the delivery in `eventId` when the
 * event comes from an outbox, and drops a socket whose `send` throws; it never
 * throws itself. To reach the sockets of other processes, use `redisHub` of
 * `@afora/ws/redis`, or a `WsHub` of your own, checked with `hubContract` of
 * `@afora/ws/testing`.
 */
export function wsHub(): WsHub {
	const topics = new Map<string, Set<WsSocket>>();
	const drop = (socket: WsSocket) => {
		for (const [topic, sockets] of topics) {
			sockets.delete(socket);
			if (sockets.size === 0) topics.delete(topic);
		}
	};
	return Object.freeze({
		subscribe(topic: string, socket: WsSocket) {
			let sockets = topics.get(topic);
			if (!sockets) {
				sockets = new Set();
				topics.set(topic, sockets);
			}
			sockets.add(socket);
		},
		unsubscribe(topic: string, socket: WsSocket) {
			const sockets = topics.get(topic);
			if (!sockets) return;
			sockets.delete(socket);
			if (sockets.size === 0) topics.delete(topic);
		},
		size(topic: string) {
			return topics.get(topic)?.size ?? 0;
		},
		publish(
			topic: string,
			event: PublishedEvent,
			delivery?: PublishedDelivery,
		) {
			const sockets = topics.get(topic);
			if (!sockets) return;
			const text = JSON.stringify({
				topic,
				event,
				...(delivery === undefined ? {} : { eventId: delivery.id }),
			});
			for (const socket of [...sockets]) {
				try {
					socket.send(text);
				} catch {
					drop(socket);
				}
			}
		},
	});
}

/**
 * Whether `hub` hears the other processes, waiting a little for one that says
 * so (`redisHub`): what they publish before that is only in the outbox.
 */
export async function hears(hub: WsHub): Promise<boolean> {
	const { ready } = hub as { readonly ready?: () => Promise<void> };
	if (typeof ready !== "function") return true;
	let stop = () => {};
	const late = new Promise<false>((resolve) => {
		stop = after(READY_MS, () => resolve(false));
	});
	const heard = ready.call(hub).then(
		() => true,
		() => false,
	);
	return Promise.race([heard, late]).finally(stop);
}
