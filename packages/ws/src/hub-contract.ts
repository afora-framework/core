import type { PublishedEvent } from "@afora/core";
import type { WsHub, WsSocket } from "./hub";

/** The parts of a test runner the kit uses; `bun:test`, vitest and jest fit. */
export interface HubContractRunner {
	describe(name: string, body: () => void): void;
	it(name: string, body: () => unknown): void;
}

/** A socket the kit subscribes, and what reached it. */
export interface HubContractSocket {
	/** What the hub is given. */
	readonly socket: WsSocket;
	/** The texts it was sent, in order. */
	readonly received: readonly string[];
	/** Ends the connection with no goodbye: what the hub sends it from here on is lost. */
	drop(): void | Promise<void>;
}

/** What `create` gives for one case. */
export interface HubUnderTest {
	readonly hub: WsHub;
	/** The hub of another process, for `processes: "many"`. */
	readonly peer?: WsHub;
	/**
	 * A new socket of `hub`, or of `peer`. An object that keeps what it is
	 * sent, by default: give it for a hub that only takes the sockets of its
	 * runtime.
	 */
	socket?(of: WsHub): HubContractSocket | Promise<HubContractSocket>;
	/** Ends what `create` started. */
	close?(): void | Promise<void>;
}

/** What {@link hubContract} takes besides the runner. */
export interface HubContractSettings {
	/** Names the suite: `hub contract (<name>)`. */
	readonly name?: string;
	/** Makes the hub of one case, with no subscriber. */
	readonly create: () => HubUnderTest | Promise<HubUnderTest>;
	/**
	 * `"many"` for a hub that reaches the sockets of other processes: `create`
	 * gives a `peer` too, and the cases of two hubs run.
	 *
	 * @default "one"
	 */
	readonly processes?: "one" | "many";
	/**
	 * Takes away what is between the processes, and brings it back: with it,
	 * the cases of a lost connection run. For `processes: "many"`.
	 */
	readonly broker?: {
		stop(): void | Promise<void>;
		start(): void | Promise<void>;
	};
	/**
	 * How long an event has to arrive, and a hub to hear its broker again, in
	 * milliseconds. Keep it under the time limit of a test of the runner.
	 *
	 * @default 4000
	 */
	readonly timeoutMs?: number;
}

/** A failure of the kit, with a message that says what the hub did. */
class HubContractFailure extends Error {
	override readonly name = "HubContractFailure";
}

const fail = (message: string): never => {
	throw new HubContractFailure(message);
};

const same = (where: string, given: unknown, expected: unknown) => {
	const [a, b] = [JSON.stringify(given), JSON.stringify(expected)];
	if (a !== b) fail(`${where}: expected ${b}, got ${a}.`);
};

const pause = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

const eventOf = (
	name: string,
	entity: PublishedEvent["entity"] = {},
): PublishedEvent => ({ name, command: "Kit", operation: "run", entity });

function plainSocket(): HubContractSocket {
	const received: string[] = [];
	let gone = false;
	return {
		received,
		socket: {
			send(text) {
				if (gone) throw new Error("The socket is closed.");
				received.push(text);
			},
		},
		drop() {
			gone = true;
		},
	};
}

/** Publishes, and settles when the hub does; what it rejects with is for the caller, not for the kit. */
const publish = async (hub: WsHub, topic: string, event: PublishedEvent) => {
	try {
		await hub.publish(topic, event);
	} catch {
		// A hub may say that a broker is away.
	}
};

/** The names of the events of `topic` that reached `socket`, in order. */
const namesOf = (socket: HubContractSocket, topic: string): string[] =>
	socket.received
		.map((text) => JSON.parse(text) as { topic: string; event: PublishedEvent })
		.filter((push) => push.topic === topic)
		.map((push) => push.event.name);

/**
 * The contract test kit of a `WsHub`. It checks that an event reaches each
 * socket subscribed to its topic once, as `{ topic, event }`, and no other;
 * that a topic keeps the order of its events; that a socket that left, or is
 * gone, gets nothing and holds back no other; and that `size` counts. With
 * `processes: "many"`, that the same holds from one hub to another; and with
 * `broker`, that sockets and their topics outlive a lost connection.
 *
 * ```ts
 * import { describe, it } from "bun:test";
 * import { wsHub } from "@afora/ws";
 * import { hubContract } from "@afora/ws/testing";
 *
 * hubContract({ describe, it }, { create: () => ({ hub: wsHub() }) });
 * ```
 *
 * @experimental
 */
export function hubContract(
	runner: HubContractRunner,
	settings: HubContractSettings,
): void {
	const { create, processes = "one", broker, timeoutMs = 4_000 } = settings;

	const until = async (what: string, done: () => boolean) => {
		const deadline = Date.now() + timeoutMs;
		while (!done()) {
			if (Date.now() > deadline) fail(`${what}, in ${timeoutMs} ms.`);
			await pause(5);
		}
	};

	/** Publishes `end` until it arrives: what was published before it on this topic is there by then. */
	const ended = async (
		from: WsHub,
		topic: string,
		sockets: readonly HubContractSocket[],
	) => {
		await publish(from, topic, eventOf("end"));
		await until(
			`The last event of "${topic}" did not reach every socket subscribed`,
			() => sockets.every((socket) => namesOf(socket, topic).includes("end")),
		);
	};

	/** Settles once what `from` publishes reaches a socket of `to`. */
	const connected = async (from: WsHub, to: WsHub, kit: Kit) => {
		const probe = await kit.socket(to);
		const topic = kit.topic("probe");
		to.subscribe(topic, probe.socket);
		const deadline = Date.now() + timeoutMs;
		while (probe.received.length === 0) {
			if (Date.now() > deadline) {
				fail(
					`What one hub publishes did not reach the other in ${timeoutMs} ms.`,
				);
			}
			void publish(from, topic, eventOf("probe"));
			await pause(20);
		}
		to.unsubscribe(topic, probe.socket);
	};

	interface Kit {
		readonly hub: WsHub;
		/** The hub of the other process; the same as `hub` where there is one. */
		readonly peer: WsHub;
		socket(of?: WsHub): Promise<HubContractSocket>;
		/** A topic of this case only, since a broker is shared. */
		topic(name: string): string;
	}

	const it = (name: string, run: (kit: Kit) => Promise<void>) =>
		runner.it(name, async () => {
			const made = await create();
			const prefix = `kit/${Math.random().toString(36).slice(2)}`;
			if (processes === "many" && made.peer === undefined) {
				fail('With processes: "many", create gives a "peer".');
			}
			const kit: Kit = {
				hub: made.hub,
				peer: made.peer ?? made.hub,
				socket: async (of = made.hub) =>
					(await made.socket?.(of)) ?? plainSocket(),
				topic: (topic) => `${prefix}/${topic}`,
			};
			try {
				if (kit.peer !== kit.hub) {
					await connected(kit.hub, kit.peer, kit);
					await connected(kit.peer, kit.hub, kit);
				}
				await run(kit);
			} finally {
				await made.close?.();
			}
		});

	runner.describe(
		settings.name === undefined
			? "hub contract"
			: `hub contract (${settings.name})`,
		() => {
			it("an event reaches each socket of its topic once, as { topic, event } (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				const topic = kit.topic("a");
				hub.subscribe(topic, a.socket);
				hub.subscribe(topic, b.socket);
				const event: PublishedEvent = {
					...eventOf("changed", null),
					payload: {
						text: 'café "\u2028" 🌱',
						list: [1, null, { deep: true }],
					},
				};
				await publish(hub, topic, event);
				await ended(hub, topic, [a, b]);
				for (const socket of [a, b]) {
					same("What a socket got", namesOf(socket, topic), ["changed", "end"]);
					same("The push", JSON.parse(socket.received[0] as string), {
						topic,
						event,
					});
				}
			});

			it("an event reaches no socket of another topic (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				hub.subscribe(kit.topic("a"), a.socket);
				hub.subscribe(kit.topic("a/b"), b.socket);
				await publish(hub, kit.topic("a"), eventOf("one"));
				await publish(hub, kit.topic("none"), eventOf("none"));
				await ended(hub, kit.topic("a"), [a]);
				await ended(hub, kit.topic("a/b"), [b]);
				same("The first socket", a.received.length, 2);
				same("The socket of another topic", b.received.length, 1);
			});

			it("a socket that unsubscribed gets nothing more, and keeps its other topics (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				const [left, kept] = [kit.topic("left"), kit.topic("kept")];
				for (const topic of [left, kept]) {
					hub.subscribe(topic, a.socket);
					hub.subscribe(topic, b.socket);
				}
				await publish(hub, left, eventOf("before"));
				await until("The event before did not arrive", () =>
					[a, b].every((socket) => namesOf(socket, left).length === 1),
				);
				hub.unsubscribe(left, a.socket);
				hub.unsubscribe(left, a.socket); // Again, and of a topic with no one: nothing to do.
				hub.unsubscribe(kit.topic("never"), a.socket);
				await publish(hub, left, eventOf("after"));
				await ended(hub, left, [b]);
				await ended(hub, kept, [a, b]);
				same("The socket that left", namesOf(a, left), ["before"]);
				same("The one that stayed", namesOf(b, left), [
					"before",
					"after",
					"end",
				]);
			});

			it("a socket subscribed twice to a topic gets an event once, and leaves at once (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				const topic = kit.topic("a");
				hub.subscribe(topic, a.socket);
				hub.subscribe(topic, a.socket);
				hub.subscribe(topic, b.socket);
				await publish(hub, topic, eventOf("one"));
				await ended(hub, topic, [a, b]);
				same("The socket", namesOf(a, topic), ["one", "end"]);
				hub.unsubscribe(topic, a.socket);
				same("size after it left", hub.size(topic), 1);
			});

			it("size counts the sockets of a topic (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				const topic = kit.topic("a");
				same("size with no one", hub.size(topic), 0);
				hub.subscribe(topic, a.socket);
				hub.subscribe(topic, b.socket);
				same("size with two", hub.size(topic), 2);
				same("size of another topic", hub.size(kit.topic("b")), 0);
				hub.unsubscribe(topic, a.socket);
				hub.unsubscribe(topic, b.socket);
				same("size after both left", hub.size(topic), 0);
			});

			it("the events of a topic arrive in the order they were published (#673)", async (kit) => {
				const { hub } = kit;
				const a = await kit.socket();
				const topic = kit.topic("a");
				hub.subscribe(topic, a.socket);
				const names = Array.from({ length: 200 }, (_, index) => `e${index}`);
				await Promise.all(
					names.map((name) => publish(hub, topic, eventOf(name))),
				);
				await ended(hub, topic, [a]);
				same("The events", namesOf(a, topic), [...names, "end"]);
			});

			it("a socket that is gone holds back no other, and is forgotten (#673)", async (kit) => {
				const { hub } = kit;
				const [gone, a] = [await kit.socket(), await kit.socket()];
				const topic = kit.topic("a");
				hub.subscribe(topic, gone.socket);
				hub.subscribe(topic, a.socket);
				await gone.drop();
				await publish(hub, topic, eventOf("one"));
				await ended(hub, topic, [a]);
				same("The other socket", namesOf(a, topic), ["one", "end"]);
				await until(
					"The hub still counts a socket that is gone",
					() => hub.size(topic) === 1,
				);
			});

			if (processes !== "many") return;

			it("an event of one hub reaches the sockets of both, once each and in order (#673)", async (kit) => {
				const { hub, peer } = kit;
				const [here, there] = [await kit.socket(), await kit.socket(peer)];
				const names = Array.from({ length: 200 }, (_, index) => `e${index}`);
				for (const [from, topic] of [
					[hub, kit.topic("a")],
					[peer, kit.topic("b")],
				] as const) {
					hub.subscribe(topic, here.socket);
					peer.subscribe(topic, there.socket);
					await Promise.all(
						names.map((name) => publish(from, topic, eventOf(name))),
					);
					await ended(from, topic, [here, there]);
					same("The socket here", namesOf(here, topic), [...names, "end"]);
					same("The socket there", namesOf(there, topic), [...names, "end"]);
				}
			});

			it("a socket that leaves one hub leaves the sockets of the other (#673)", async (kit) => {
				const { hub, peer } = kit;
				const [here, there] = [await kit.socket(), await kit.socket(peer)];
				const topic = kit.topic("a");
				hub.subscribe(topic, here.socket);
				peer.subscribe(topic, there.socket);
				hub.unsubscribe(topic, here.socket);
				await publish(hub, topic, eventOf("one"));
				await ended(hub, topic, [there]);
				same("The socket there", namesOf(there, topic), ["one", "end"]);
				same("The socket that left", here.received.length, 0);
			});

			if (broker === undefined) return;

			it("while the broker is away, sockets stay and events reach those of their process (#673)", async (kit) => {
				const { hub } = kit;
				const [a, b] = [await kit.socket(), await kit.socket()];
				const topic = kit.topic("a");
				hub.subscribe(topic, a.socket);
				await broker.stop();
				try {
					void publish(hub, topic, eventOf("away"));
					await until("An event did not reach a socket of its process", () =>
						namesOf(a, topic).includes("away"),
					);
					hub.subscribe(topic, b.socket);
					same("size", hub.size(topic), 2);
					void publish(hub, topic, eventOf("still"));
					await until("An event did not reach a socket of its process", () =>
						[a, b].every((socket) => namesOf(socket, topic).includes("still")),
					);
					same("The first socket", namesOf(a, topic), ["away", "still"]);
				} finally {
					await broker.start();
				}
			});

			it("a broker that goes away and returns leaves no subscription lost (#673)", async (kit) => {
				const { hub, peer } = kit;
				const [before, during] = [
					await kit.socket(peer),
					await kit.socket(peer),
				];
				const topic = kit.topic("a");
				peer.subscribe(topic, before.socket);
				await broker.stop();
				try {
					peer.subscribe(topic, during.socket);
					await pause(50);
				} finally {
					await broker.start();
				}
				await connected(hub, peer, kit);
				await connected(peer, hub, kit);
				await publish(hub, topic, eventOf("back"));
				await ended(hub, topic, [before, during]);
				for (const socket of [before, during]) {
					same("A socket subscribed", namesOf(socket, topic), ["back", "end"]);
				}
			});
		},
	);
}
