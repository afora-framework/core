/**
 * `@afora/ws/redis`: a hub for more than one process, over the publish and
 * subscribe of Redis (or of any broker with the two). Experimental.
 */
import { ExceptionLayers, exceptionOf, type PublishedEvent } from "@afora/core";
import type { PublishedDelivery } from "@afora/core/experimental";
import { type WsHub, wsHub } from "./hub";

/** An option of `redisHub` that cannot be used; `details.reason` says why. */
export const InvalidRedisHubOptions = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidRedisHubOptions",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * An event the broker did not take: it reached the sockets of this process
 * and those of no other. `details.reason` says why.
 */
export const HubPublishFailed = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "HubPublishFailed",
	message: ({
		topic,
		reason,
	}: {
		readonly topic: string;
		readonly reason: string;
	}) =>
		`An event of "${topic}" did not reach the sockets of the other processes: ${reason}`,
});

/** The subscription of the hub to its channel failed, or stopped giving messages: the hub makes it again. */
export const HubSubscriptionLost = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "HubSubscriptionLost",
	message: ({ channel }: { readonly channel: string }) =>
		`The hub does not hear the channel "${channel}": it subscribes again.`,
});

/** A message of the channel that is not one of a hub: it was left out. `details.reason` says why. */
export const InvalidHubMessage = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidHubMessage",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * What the hub asks of a Redis client: two functions the application writes
 * over the library it uses (the README has them for node-redis, ioredis and
 * Bun). A connection that subscribes usually takes no other command, so the
 * two are over two connections.
 */
export interface RedisHubClient {
	/**
	 * Sends `message` to `channel`; settles once the broker answered. Over one
	 * connection, so that messages leave in the order of the calls: one that
	 * another overtakes, as over a pool, is lost to the other processes.
	 */
	publish(channel: string, message: string): unknown;
	/**
	 * Calls `listener` with each message of `channel`; settles once
	 * subscribed. Called again, with the same listener, when the subscription
	 * failed or was lost: open a new connection then, since the old one may be
	 * open and carry nothing.
	 */
	subscribe(channel: string, listener: (message: string) => void): unknown;
}

/** The options of {@link redisHub}. */
export interface RedisHubOptions {
	readonly client: RedisHubClient;
	/**
	 * The channel the processes share. Applications, or environments, on one
	 * Redis need one each.
	 *
	 * @default "afora:hub"
	 */
	readonly channel?: string;
	/**
	 * The largest message sent to or read from the channel, in bytes.
	 *
	 * @default 1_048_576
	 */
	readonly maxMessageBytes?: number;
	/**
	 * How often the hub checks that it still hears its channel, in
	 * milliseconds: it sends a message to itself, and subscribes again when
	 * that does not come back.
	 *
	 * @default 5000
	 */
	readonly checkMs?: number;
	/**
	 * Told what no caller sees: a `HubSubscriptionLost` for each attempt that
	 * failed, and an `InvalidHubMessage` for each message left out.
	 */
	readonly onError?: (error: Error) => void;
}

/** What {@link redisHub} gives: a `WsHub` that also has a connection to make and to leave. */
export interface RedisHub extends WsHub {
	/**
	 * Settles once events of the other processes reach this hub. It starts the
	 * subscription, which the first `subscribe` does otherwise. While the
	 * broker is away it waits, so do not hold the start of a server on it if
	 * the server can do without. Never rejects.
	 */
	ready(): Promise<void>;
	/**
	 * Stops listening and sending: from here on the hub reaches the sockets of
	 * this process. The connections belong to the application, which closes them.
	 */
	close(): void;
}

/** How long the broker has to answer; past it, it is away. */
const ANSWER_MS = 2_000;
/**
 * How long events are not sent after one had no answer, so that a client that
 * queues while it is away holds up few calls, and queues few events.
 */
const AWAY_MS = 2_000;
/** How long a failed subscription waits to be made again, and a check to come back. */
const SETTLE_MS = 1_000;
/** The longest topic a session can hold (protocol.ts); a longer one has no socket. */
const MAX_NAME = 512;
/** How many other hubs, and stored deliveries, are remembered to leave out a repeat. */
const MAX_HUBS = 1_000;
const MAX_DELIVERIES = 10_000;

const encoder = new TextEncoder();

/** Whether `text` has more than `max` bytes; it is only encoded when its length does not say. */
const isOver = (text: string, max: number) =>
	text.length > max ||
	(text.length * 3 > max && encoder.encode(text).byteLength > max);

const isName = (value: unknown): value is string =>
	typeof value === "string" && value !== "" && value.length <= MAX_NAME;

/** What goes through the channel. Without `topic`, a hub checking that it hears itself. */
interface HubMessage {
	/** The version of this shape; a hub leaves out the ones it does not know. */
	readonly v: 1;
	/** The hub that sent it, and its count of messages. */
	readonly from: string;
	readonly n: number;
	/** The id of the stored delivery the event comes from. */
	readonly id?: string;
	readonly topic?: string;
	readonly event?: PublishedEvent;
}

function isEvent(value: unknown): value is PublishedEvent {
	if (typeof value !== "object" || value === null) return false;
	const { name, command, operation, entity } = value as Record<string, unknown>;
	return (
		typeof name === "string" &&
		typeof command === "string" &&
		typeof operation === "string" &&
		entity !== undefined
	);
}

/** The message in `text`, or why it is not one. */
function readMessage(text: unknown, maxBytes: number): HubMessage | string {
	if (typeof text !== "string") return "A message of the channel is not text.";
	if (isOver(text, maxBytes)) {
		return `A message of the channel is larger than ${maxBytes} bytes.`;
	}
	let given: Record<string, unknown> | null;
	try {
		given = JSON.parse(text);
	} catch {
		return "A message of the channel is not valid JSON.";
	}
	if (
		typeof given !== "object" ||
		given === null ||
		given.v !== 1 ||
		!isName(given.from) ||
		!Number.isSafeInteger(given.n) ||
		(given.id !== undefined && !isName(given.id)) ||
		(given.topic !== undefined &&
			(typeof given.topic !== "string" || !isEvent(given.event)))
	) {
		return "A message of the channel is not one of a hub of this version.";
	}
	return given as unknown as HubMessage;
}

function optionsProblem(options: RedisHubOptions): string | undefined {
	const { client, channel, maxMessageBytes, checkMs, onError } = options ?? {};
	if (
		typeof client?.publish !== "function" ||
		typeof client.subscribe !== "function"
	) {
		return "Expected redisHub.client to have the functions publish and subscribe.";
	}
	if (
		channel !== undefined &&
		(typeof channel !== "string" || channel === "")
	) {
		return "Expected redisHub.channel to be a non-empty string.";
	}
	for (const [name, value] of Object.entries({ maxMessageBytes, checkMs })) {
		if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
			return `Expected redisHub.${name} to be a whole number, 1 or more.`;
		}
	}
	if (onError !== undefined && typeof onError !== "function") {
		return "Expected redisHub.onError to be a function.";
	}
	return undefined;
}

/** Adds `key` to `set`, which keeps the last `max`. */
function remember(set: Set<string>, key: string, max: number) {
	set.add(key);
	if (set.size > max) set.delete(set.values().next().value as string);
}

/**
 * A `WsHub` over the publish and subscribe of Redis, for an application that
 * runs in more than one process: an event published on one hub reaches the
 * sockets of every hub on the same channel.
 *
 * - `publish` reaches the sockets of this process first, with no broker in
 *   between, then sends the event to the others. The promise it gives settles
 *   when the broker took it, and rejects with `HubPublishFailed` when it did
 *   not, within 2 seconds: `publishEvents` logs that, and `outboxEvents`
 *   tries again. Left unread, the rejection is not an unhandled one.
 * - Events of one topic published on one hub arrive everywhere in that
 *   order. Between two hubs there is no order.
 * - While the broker is away, sockets and their topics stay, and events reach
 *   the sockets of the process that published them. What the other processes
 *   missed is not sent again.
 * - An event from the outbox is delivered once per hub, though it is sent
 *   again, while its id is among the last 10,000.
 * - `size` counts the sockets of this process.
 *
 * Every hub reads every event of the channel, and gives it to the sockets it
 * has. Who can publish to the channel can send an event to any socket: keep
 * the Redis to the application.
 *
 * @experimental
 */
export function redisHub(options: RedisHubOptions): RedisHub {
	const reason = optionsProblem(options);
	if (reason !== undefined) {
		throw new InvalidRedisHubOptions({
			source: "redisHub",
			details: { reason },
		});
	}
	const {
		client,
		channel = "afora:hub",
		maxMessageBytes = 1_048_576,
		checkMs = 5_000,
		onError,
	} = options;
	const settleMs = Math.min(SETTLE_MS, checkMs);

	const local = wsHub();
	/** The count of the last message of each other hub, the least recent first. */
	const counts = new Map<string, number>();
	const deliveries = new Set<string>();
	const waiting = new Set<() => void>();
	// Made on first use: Workers give no random values while a module loads.
	let self: string | undefined;
	let count = 0;
	let started = false;
	let closed = false;
	let listening = false;
	let heard = false;
	let awayUntil = 0;
	let wake: (() => void) | undefined;

	const tell = (error: Error) => {
		try {
			onError?.(error);
		} catch {
			// What the application does with an error is not the hub's to fail on.
		}
	};

	/** Settles after `ms`, or when the hub closes; it does not keep the process running. */
	const pause = (ms: number) =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, ms);
			(timer as { unref?: () => void }).unref?.();
			wake = () => {
				clearTimeout(timer);
				resolve();
			};
		});

	/** What `run` gives, or a rejection when the broker does not answer in time. */
	const answered = (run: () => unknown, onSilence?: () => void) =>
		new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				onSilence?.();
				reject(new Error(`no answer in ${ANSWER_MS} ms.`));
			}, ANSWER_MS);
			(timer as { unref?: () => void }).unref?.();
			// Called now, not in a microtask: messages leave in the order of the calls.
			(async () => run())()
				.then(resolve, reject)
				.finally(() => clearTimeout(timer));
		});

	const send = async (
		message: Pick<HubMessage, "id" | "topic" | "event">,
	): Promise<void> => {
		self ??= crypto.randomUUID();
		count += 1;
		const text = JSON.stringify({ v: 1, from: self, n: count, ...message });
		if (isOver(text, maxMessageBytes)) {
			throw new Error(`it is larger than ${maxMessageBytes} bytes.`);
		}
		await answered(
			() => client.publish(channel, text),
			() => {
				awayUntil = Date.now() + AWAY_MS;
			},
		);
		awayUntil = 0;
	};

	const receive = (text: unknown) => {
		if (closed) return;
		const message = readMessage(text, maxMessageBytes);
		if (typeof message === "string") {
			return tell(
				new InvalidHubMessage({
					source: "redisHub",
					details: { reason: message },
				}),
			);
		}
		const { from, n, id, topic, event } = message;
		if (from === self) {
			heard = true;
			return;
		}
		// The same message again: a listener called twice, or a publish the client repeated.
		if (n <= (counts.get(from) ?? Number.NEGATIVE_INFINITY)) return;
		counts.delete(from);
		counts.set(from, n);
		if (counts.size > MAX_HUBS) {
			counts.delete(counts.keys().next().value as string);
		}
		if (topic === undefined) return;
		if (id !== undefined) {
			if (deliveries.has(id)) return;
			remember(deliveries, id, MAX_DELIVERIES);
		}
		try {
			local.publish(
				topic,
				event as PublishedEvent,
				id === undefined ? undefined : { id, attempt: 1 },
			);
		} catch {
			// Nested past what this runtime writes as JSON: no socket could be sent it.
		}
	};

	/** Subscribes, and again whenever the hub stops hearing itself, until it closes. */
	const listen = async () => {
		while (!closed) {
			if (!listening) {
				try {
					await answered(() => client.subscribe(channel, receive));
					listening = true;
				} catch (cause) {
					if (closed) return;
					tell(
						new HubSubscriptionLost({
							source: "redisHub",
							cause,
							details: { channel },
						}),
					);
					await pause(settleMs);
					continue;
				}
				for (const resolve of waiting) resolve();
				waiting.clear();
			}
			await pause(checkMs);
			if (closed) return;
			heard = false;
			try {
				await send({});
			} catch {
				continue; // Not sent, so its silence says nothing of the subscription.
			}
			if (!heard) await pause(settleMs);
			if (heard || closed) continue;
			listening = false;
			tell(
				new HubSubscriptionLost({ source: "redisHub", details: { channel } }),
			);
		}
	};
	const start = () => {
		if (started || closed) return;
		started = true;
		void listen();
	};

	const relay = async (
		topic: string,
		event: PublishedEvent,
		id: string | undefined,
	) => {
		if (id === undefined) local.publish(topic, event);
		else if (!deliveries.has(id)) {
			remember(deliveries, id, MAX_DELIVERIES);
			local.publish(topic, event, { id, attempt: 1 });
		}
		if (closed) return;
		try {
			if (Date.now() < awayUntil) throw new Error("the broker is away.");
			await send({ ...(id === undefined ? {} : { id }), topic, event });
		} catch (cause) {
			const reason = cause instanceof Error ? cause.message : String(cause);
			throw new HubPublishFailed({
				source: "redisHub",
				cause,
				details: { topic, reason },
			});
		}
	};

	return Object.freeze({
		subscribe(topic, socket) {
			start();
			local.subscribe(topic, socket);
		},
		unsubscribe: local.unsubscribe,
		size: local.size,
		publish(
			topic: string,
			event: PublishedEvent,
			delivery?: PublishedDelivery,
		) {
			const sent = relay(topic, event, delivery?.id);
			// Whoever awaits it gets the failure; whoever does not is not stopped by it.
			sent.catch(() => {});
			return sent;
		},
		ready() {
			start();
			if (listening || closed) return Promise.resolve();
			return new Promise<void>((resolve) => waiting.add(resolve));
		},
		close() {
			closed = true;
			listening = false;
			wake?.();
			for (const resolve of waiting) resolve();
			waiting.clear();
		},
	} satisfies RedisHub);
}
