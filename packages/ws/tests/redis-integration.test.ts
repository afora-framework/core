/**
 * `redisHub` over a real Redis, with Bun's client as the README gives it.
 * Skipped without AFORA_REDIS_URL (`redis://localhost:6379`), which the CI
 * sets: the connections go through a proxy of the test, which cuts them.
 */
import { afterAll, describe, expect, it, test } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import type { Socket } from "bun";
import { hono } from "../../hono/src/index";
import { type RedisHubClient, redisHub } from "../src/redis";
import { hubContract } from "../src/testing";
import { fakeSocket, realtime } from "./fixture";
import { as, HTTP, shop } from "./live-fixture";
import { bunRedis } from "./recipes/bun-redis";
import { office, person, until } from "./rooms-fixture";

const url = process.env.AFORA_REDIS_URL;
const run = url === undefined ? describe.skip : describe;
const target = new URL(url ?? "redis://localhost:6379");

/** A TCP proxy to the Redis, whose connections can be cut. */
function proxyOf() {
	interface Link {
		waiting: Buffer[];
		redis?: Socket;
	}
	const links = new Set<Socket<Link>>();
	const listen = (port: number) =>
		Bun.listen<Link>({
			hostname: "127.0.0.1",
			port,
			socket: {
				async open(client) {
					client.data = { waiting: [] };
					links.add(client);
					const redis = await Bun.connect({
						hostname: target.hostname,
						port: Number(target.port || 6379),
						socket: {
							data: (_redis, data) => void client.write(data),
							close: () => void client.end(),
						},
					});
					client.data.redis = redis;
					for (const data of client.data.waiting) redis.write(data);
				},
				data(client, data) {
					if (client.data.redis) client.data.redis.write(data);
					else client.data.waiting.push(Buffer.from(data));
				},
				close(client) {
					links.delete(client);
					client.data.redis?.end();
				},
			},
		});
	let server = listen(0);
	const { port } = server;
	return {
		url: `redis://127.0.0.1:${port}`,
		stop() {
			server.stop(true);
			for (const link of links) link.terminate();
		},
		start() {
			server = listen(port);
		},
	};
}

/** A channel of this run, since the Redis may be shared. */
const channelOf = () => `afora:test:${crypto.randomUUID()}`;

if (url !== undefined) {
	const proxy = proxyOf();
	afterAll(() => proxy.stop());
	hubContract(
		{ describe, it },
		{
			name: "redisHub on a real Redis",
			processes: "many",
			broker: proxy,
			create() {
				const channel = channelOf();
				const clients = [bunRedis(proxy.url), bunRedis(proxy.url)];
				const [hub, peer] = clients.map((client: RedisHubClient) =>
					redisHub({ client, channel, checkMs: 100 }),
				) as [ReturnType<typeof redisHub>, ReturnType<typeof redisHub>];
				return {
					hub,
					peer,
					close() {
						hub.close();
						peer.close();
						for (const client of clients) client.close();
					},
				};
			},
		},
	);
}

run("redisHub between processes, on a real Redis", () => {
	test("events of commands of another process reach a socket, in order (#673)", async () => {
		const channel = channelOf();
		const client = bunRedis(url as string);
		const hub = redisHub({ client, channel });
		const { endpoint } = realtime({}, "feed", hub);
		const socket = fakeSocket();
		const session = endpoint.session(socket, { hub });
		await session.message(JSON.stringify({ id: 1, subscribe: "feed" }));
		await hub.ready();

		const publisher = Bun.spawn(
			[
				process.execPath,
				`${import.meta.dir}/publisher-process.ts`,
				url as string,
				channel,
				"20",
			],
			{ stdout: "inherit", stderr: "inherit" },
		);
		expect(await publisher.exited).toBe(0);
		for (let tries = 0; socket.sent.length < 21 && tries < 200; tries++) {
			await Bun.sleep(10);
		}
		const pushes = socket.sent.slice(1) as {
			topic: string;
			event: { name: string; entity: { title: string; secret: string } };
		}[];
		expect(pushes.map((push) => push.event.entity.title)).toEqual(
			Array.from({ length: 20 }, (_, index) => `post ${index}`),
		);
		expect(pushes[0]).toMatchObject({
			topic: "feed",
			event: { name: "published", entity: { secret: "********" } },
		});
		hub.close();
		client.close();
	}, 20_000);
});

run("what is built on redisHub, on a real Redis", () => {
	/** The hubs of two processes, on one channel, and what closes them. */
	const pair = async () => {
		const channel = channelOf();
		const clients = [bunRedis(url as string), bunRedis(url as string)];
		const hubs = clients.map((client) => redisHub({ client, channel })) as [
			ReturnType<typeof redisHub>,
			ReturnType<typeof redisHub>,
		];
		await Promise.all(hubs.map((hub) => hub.ready()));
		return {
			hubs,
			close() {
				for (const hub of hubs) hub.close();
				for (const client of clients) client.close();
			},
		};
	};

	test("two processes see the members of each other, and one that dies leaves none (#672)", async () => {
		const { hubs, close } = await pair();
		const provider = inMemoryProvider();
		const doc = { leaveAfterSeconds: 1 };
		const [here, there] = hubs.map((hub) => office({ hub, provider, doc })) as [
			ReturnType<typeof office>,
			ReturnType<typeof office>,
		];
		const room = `docs/${await here.doc("ana")}`;
		const one = here.connect(person("ana"));
		const two = there.connect(person("ana"));
		const beats = setInterval(() => {
			one.session.alive();
			two.session.alive();
		}, 100);
		await one.ask({ join: room, state: { cursor: 1 } });
		const joined = await two.ask({ join: room, state: { cursor: 2 } });
		expect(joined.count).toBe(2);
		await until(() => one.pushes(room).length === 1);
		expect(one.pushes(room)[0].joined).toMatchObject([
			{ id: joined.you, state: { cursor: 2 } },
		]);
		await two.ask({ update: room, state: { cursor: 3 } });
		await until(() => one.pushes(room).length === 2);
		expect(one.pushes(room)[1].changed).toEqual([
			{ id: joined.you, state: { cursor: 3 } },
		]);
		expect(await here.rooms.count(room)).toBe(2);
		// The other process says nothing any more, not even goodbye.
		hubs[1].close();
		await until(() => one.pushes(room).some(({ left }) => left));
		expect(one.pushes(room).at(-1)).toEqual({
			room,
			left: [joined.you],
			count: 1,
		});
		clearInterval(beats);
		close();
	}, 20_000);

	test("a live query of one process is told of an event of the other (#369)", async () => {
		const { hubs, close } = await pair();
		const app = shop(hono(HTTP), { hub: hubs[0] });
		const other = shop(hono(HTTP), { hub: hubs[1], provider: app.provider });
		const abort = new AbortController();
		const response = await (
			app.build() as { fetch(request: Request): Promise<Response> }
		).fetch(
			new Request(`http://localhost/events?live=ListMine`, {
				headers: await as("ana"),
				signal: abort.signal,
			}),
		);
		expect(response.status).toBe(200);
		let seen = "";
		void (async () => {
			const decoder = new TextDecoder();
			for await (const chunk of response.body as ReadableStream<Uint8Array>) {
				seen += decoder.decode(chunk);
			}
		})().catch(() => {});
		await Bun.sleep(100);
		expect(seen).not.toContain("event: live");
		await other.place("from the other process");
		await until(() => seen.includes("event: live"), 8000);
		abort.abort();
		close();
	}, 20_000);
});
