import { afterEach, describe, expect, it, test } from "bun:test";
import type { PublishedEvent } from "@afora/core";
import { type RedisHubOptions, redisHub } from "../src/redis";
import { hubContract } from "../src/testing";
import { memoryBroker } from "./broker";
import { fakeSocket } from "./fixture";

const shared = memoryBroker();
hubContract(
	{ describe, it },
	{
		name: "redisHub",
		processes: "many",
		broker: shared,
		create() {
			const hub = redisHub({ client: shared.client(), checkMs: 20 });
			const peer = redisHub({ client: shared.client(), checkMs: 20 });
			return {
				hub,
				peer,
				close() {
					hub.close();
					peer.close();
				},
			};
		},
	},
);

const CHANNEL = "afora:hub";
const event = (name: string): PublishedEvent => ({
	name,
	command: "Posts",
	operation: "create",
	entity: { id: "1" },
});
const names = (socket: ReturnType<typeof fakeSocket>) =>
	(socket.sent as { event: PublishedEvent }[]).map((push) => push.event.name);

const made: { close(): void }[] = [];
afterEach(() => {
	for (const hub of made.splice(0)) hub.close();
});
const hubOf = (options: RedisHubOptions) => {
	const hub = redisHub(options);
	made.push(hub);
	return hub;
};
const until = async (done: () => boolean) => {
	while (!done()) await Bun.sleep(2);
};

describe("redisHub and a broker that fails", () => {
	test("what was missed while the broker was away is not sent again (#673)", async () => {
		const broker = memoryBroker();
		const [here, there] = [
			hubOf({ client: broker.client(), checkMs: 10 }),
			hubOf({ client: broker.client(), checkMs: 10 }),
		];
		const socket = fakeSocket();
		there.subscribe("a", socket);
		await there.ready();
		broker.stop();
		await expect(here.publish("a", event("missed"))).rejects.toThrow(
			"Connection is closed.",
		);
		await Bun.sleep(40);
		broker.start();
		await until(() => broker.subscribed > 0);
		await here.publish("a", event("back"));
		await until(() => socket.sent.length > 0);
		expect(names(socket)).toEqual(["back"]);
	});

	test("a subscription lost in silence is made again, and onError is told (#673)", async () => {
		const broker = memoryBroker();
		const errors: Error[] = [];
		const hub = hubOf({
			client: broker.client(),
			checkMs: 10,
			onError: (error) => {
				errors.push(error);
				throw new Error("the log is full");
			},
		});
		await hub.ready();
		broker.forget();
		await until(() => broker.subscribed > 0);
		expect(errors.map((error) => error.name)).toEqual(["HubSubscriptionLost"]);
	});

	test("a hub that starts before its broker subscribes once it is there (#673)", async () => {
		const broker = memoryBroker();
		broker.stop();
		const hub = hubOf({ client: broker.client(), checkMs: 10 });
		let ready = false;
		const waiting = hub.ready().then(() => {
			ready = true;
		});
		await Bun.sleep(30);
		expect(ready).toBe(false);
		broker.start();
		await waiting;
		expect(broker.subscribed).toBe(1);
	});

	test("a client that never answers holds a call up for 2 seconds, and not the next (#673)", async () => {
		const calls: string[] = [];
		const hub = hubOf({
			client: {
				publish: (_channel, message) => {
					calls.push(message);
					return new Promise(() => {});
				},
				subscribe: async () => {},
			},
		});
		const socket = fakeSocket();
		hub.subscribe("a", socket);
		const started = performance.now();
		await expect(hub.publish("a", event("one"))).rejects.toThrow("no answer");
		expect(performance.now() - started).toBeLessThan(3_000);
		await expect(hub.publish("a", event("two"))).rejects.toThrow("is away");
		expect(calls).toHaveLength(1);
		expect(names(socket)).toEqual(["one", "two"]);
	});

	test("a failure nobody awaits is not an unhandled rejection (#673)", async () => {
		const unhandled: unknown[] = [];
		const listener = (error: unknown) => unhandled.push(error);
		process.on("unhandledRejection", listener);
		const broker = memoryBroker();
		broker.stop();
		void hubOf({ client: broker.client() }).publish("a", event("one"));
		void hubOf({
			client: {
				publish() {
					throw new Error("not connected");
				},
				subscribe() {},
			},
		}).publish("a", event("one"));
		await Bun.sleep(20);
		process.off("unhandledRejection", listener);
		expect(unhandled).toEqual([]);
	});
});

describe("redisHub and what it reads from the channel", () => {
	const listening = async (options: Partial<RedisHubOptions> = {}) => {
		const broker = memoryBroker();
		const errors: Error[] = [];
		const hub = hubOf({
			client: broker.client(),
			onError: (error) => errors.push(error),
			...options,
		});
		const socket = fakeSocket();
		hub.subscribe("a", socket);
		await hub.ready();
		const message = (over: object = {}) =>
			JSON.stringify({
				v: 1,
				from: "x",
				n: 1,
				topic: "a",
				event: event("ok"),
				...over,
			});
		return { broker, errors, socket, message };
	};

	test("a message that is not one of a hub is left out, and the next arrives (#673)", async () => {
		const { broker, errors, socket, message } = await listening();
		const bad = [
			"",
			"{",
			"null",
			"[]",
			"1",
			"{}",
			message({ v: 2 }),
			message({ from: 1 }),
			message({ from: "x".repeat(600) }),
			message({ n: "1" }),
			message({ n: 1.5 }),
			message({ id: {} }),
			message({ topic: 1 }),
			message({ event: undefined }),
			message({ event: null }),
			message({ event: { name: "a" } }),
			undefined as never,
			Buffer.from("{}") as never,
		];
		for (const text of bad) broker.inject(CHANNEL, text);
		expect(errors).toHaveLength(bad.length);
		expect(new Set(errors.map((error) => error.name))).toEqual(
			new Set(["InvalidHubMessage"]),
		);
		broker.inject(CHANNEL, message());
		expect(names(socket)).toEqual(["ok"]);
	});

	test("a message over maxMessageBytes is left out, and one is not sent (#673)", async () => {
		const { broker, errors, socket, message } = await listening({
			maxMessageBytes: 300,
		});
		broker.inject(CHANNEL, message({ extra: "é".repeat(120) }));
		expect(errors.map((error) => error.message)).toEqual([
			"A message of the channel is larger than 300 bytes.",
		]);
		const hub = hubOf({ client: broker.client(), maxMessageBytes: 300 });
		const large = { ...event("large"), entity: "x".repeat(300) };
		await expect(hub.publish("a", large)).rejects.toThrow("larger than 300");
		expect(broker.sent).toEqual([]);
		expect(socket.sent).toEqual([]);
	});

	test("a message nested very deep does not take the process down (#673)", async () => {
		const { broker, socket, message } = await listening();
		const deep = `${"[".repeat(400_000)}${"]".repeat(400_000)}`;
		broker.inject(
			CHANNEL,
			message({ event: { ...event("deep"), entity: "@" } }).replace(
				'"@"',
				deep,
			),
		);
		broker.inject(CHANNEL, message({ n: 2 }));
		expect(names(socket).at(-1)).toBe("ok");
	});

	test("a message heard twice, or sent again by the client, reaches a socket once (#673)", async () => {
		const { broker, socket, message } = await listening();
		for (const n of [1, 1, 2, 3, 2, 3, 4]) {
			broker.inject(CHANNEL, message({ n, event: event(`e${n}`) }));
		}
		broker.inject(CHANNEL, message({ from: "y", event: event("other") }));
		expect(names(socket)).toEqual(["e1", "e2", "e3", "e4", "other"]);
	});
});

describe("redisHub and the outbox", () => {
	type Publish = (
		topic: string,
		event: PublishedEvent,
		delivery: { id: string; attempt: number },
	) => Promise<void>;

	test("a stored event the broker refused is sent again, and each socket gets it once (#673)", async () => {
		const broker = memoryBroker();
		const [here, there] = [
			hubOf({ client: broker.client(), checkMs: 10 }),
			hubOf({ client: broker.client(), checkMs: 10 }),
		];
		const [near, far] = [fakeSocket(), fakeSocket()];
		here.subscribe("a", near);
		there.subscribe("a", far);
		await Promise.all([here.ready(), there.ready()]);
		const publish = here.publish as Publish;
		const again = there.publish as Publish;

		broker.stop();
		await expect(
			publish("a", event("paid"), { id: "d1", attempt: 1 }),
		).rejects.toMatchObject({ name: "HubPublishFailed" });
		expect(names(near)).toEqual(["paid"]);
		broker.start();
		await until(() => broker.subscribed === 2);
		await publish("a", event("paid"), { id: "d1", attempt: 2 });
		await again("a", event("paid"), { id: "d1", attempt: 3 });
		await until(() => far.sent.length > 0);
		await Bun.sleep(10);
		expect(names(near)).toEqual(["paid"]);
		expect(names(far)).toEqual(["paid"]);
	});
});

describe("redisHub, its options and its end", () => {
	test("hubs on two channels do not hear each other (#673)", async () => {
		const broker = memoryBroker();
		const a = hubOf({ client: broker.client(), channel: "a" });
		const b = hubOf({ client: broker.client(), channel: "b" });
		const socket = fakeSocket();
		b.subscribe("t", socket);
		await b.ready();
		await a.publish("t", event("one"));
		await Bun.sleep(5);
		expect(socket.sent).toEqual([]);
	});

	test("a hub only connects when it is used (#673)", async () => {
		const broker = memoryBroker();
		const hub = hubOf({ client: broker.client(), checkMs: 5 });
		await Bun.sleep(15);
		expect(broker.subscribed + broker.sent.length).toBe(0);
		await hub.publish("a", event("one"));
		expect(broker.subscribed).toBe(0);
	});

	test("a closed hub sends and hears nothing, and still reaches its own sockets (#673)", async () => {
		const broker = memoryBroker();
		const [here, there] = [
			hubOf({ client: broker.client() }),
			hubOf({ client: broker.client() }),
		];
		const socket = fakeSocket();
		here.subscribe("a", socket);
		await here.ready();
		here.close();
		await there.publish("a", event("far"));
		await here.publish("a", event("near"));
		await here.ready();
		expect(names(socket)).toEqual(["near"]);
		expect(broker.sent).toHaveLength(1);
	});

	test("options that cannot be used are refused (#673)", () => {
		const client = memoryBroker().client();
		for (const options of [
			undefined,
			{},
			{ client: {} },
			{ client: { publish() {} } },
			{ client, channel: "" },
			{ client, maxMessageBytes: 0 },
			{ client, checkMs: 1.5 },
			{ client, onError: "log" },
		]) {
			expect(() => redisHub(options as never)).toThrow("Expected redisHub.");
		}
	});
});
