import type { RedisHubClient } from "../src/redis";

/** A broker in memory, with connections that a test cuts: what `redisHub` is given in place of Redis. */
export function memoryBroker() {
	const subscriptions = new Set<{
		channel: string;
		listener: (message: string) => void;
	}>();
	const sent: string[] = [];
	let up = true;
	return {
		/** Every message the broker took. */
		sent,
		/** Sends a text to a channel, as anyone with access to the broker can. */
		inject(channel: string, message: string) {
			for (const each of [...subscriptions]) {
				if (each.channel === channel) each.listener(message);
			}
		},
		/** The connections end, and with them the subscriptions. */
		stop() {
			up = false;
			subscriptions.clear();
		},
		start() {
			up = true;
		},
		/** The subscriptions end, and the connections do not say so. */
		forget: () => subscriptions.clear(),
		get subscribed() {
			return subscriptions.size;
		},
		client(): RedisHubClient {
			return {
				async publish(channel, message) {
					if (!up) throw new Error("Connection is closed.");
					sent.push(message);
					await Promise.resolve();
					for (const each of [...subscriptions]) {
						if (each.channel === channel) each.listener(message);
					}
				},
				async subscribe(channel, listener) {
					if (!up) throw new Error("Connection is closed.");
					subscriptions.add({ channel, listener });
				},
			};
		},
	};
}
