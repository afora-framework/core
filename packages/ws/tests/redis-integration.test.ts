/**
 * `redisHub` over a real Redis, with Bun's client as the README gives it.
 * Skipped without AFORA_REDIS_URL (`redis://localhost:6379`), which the CI
 * sets: the connections go through a proxy of the test, which cuts them.
 */
import { afterAll, describe, expect, it, test } from "bun:test";
import type { Socket } from "bun";
import { type RedisHubClient, redisHub } from "../src/redis";
import { hubContract } from "../src/testing";
import { fakeSocket, realtime } from "./fixture";
import { bunRedis } from "./recipes/bun-redis";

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
