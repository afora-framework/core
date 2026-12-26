/** The client of `redisHub` over Bun's RedisClient, as the README gives it. */
import type { RedisHubClient } from "@afora/ws/redis";
import { RedisClient } from "bun";

export function bunRedis(url: string): RedisHubClient & { close(): void } {
	const publisher = new RedisClient(url, { enableOfflineQueue: false });
	let subscriber: RedisClient | undefined;
	return {
		async publish(channel, message) {
			// After its retries, a RedisClient connects only when asked.
			if (!publisher.connected) await publisher.connect();
			return publisher.publish(channel, message);
		},
		async subscribe(channel, listener) {
			// A RedisClient that connects again does not subscribe again: use a new one.
			subscriber?.close();
			subscriber = new RedisClient(url);
			return subscriber.subscribe(channel, listener);
		},
		close() {
			publisher.close();
			subscriber?.close();
		},
	};
}
