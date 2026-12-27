import { afterEach, describe, expect, test } from "bun:test";
import type { HttpOptions } from "@afora/core/adapters";
import { redisHub } from "../src/redis";
import { memoryBroker } from "./broker";
import {
	AUTH,
	eventOfTitle,
	follow,
	live,
	type Sink,
	until,
} from "./sse-fixture";

/** A provider of HTTP: its sink, and a real server of what the sink builds. */
export interface SseProvider {
	readonly sink: (options: HttpOptions) => Sink;
	readonly serve: (
		app: unknown,
	) => Promise<{ readonly url: string; close(): unknown }>;
}

/** What `sse` does, the same behind each provider of HTTP. */
export function sseCases(name: string, { sink, serve }: SseProvider): void {
	describe(`sse on ${name}`, () => {
		const closing: (() => unknown)[] = [];
		afterEach(async () => {
			for (const close of closing.splice(0).reverse()) await close();
		});
		const start = async (
			options: Parameters<typeof live>[1] = {},
			settings: Parameters<typeof live>[2] = {},
			http: HttpOptions = AUTH,
		) => {
			const app = live(sink(http), options, settings);
			const server = await serve(app.build());
			closing.push(() => server.close());
			return {
				...app,
				url: server.url,
				follow: async (query: string, headers: Record<string, string> = {}) => {
					const stream = await follow(`${server.url}/events${query}`, headers);
					closing.push(stream.close);
					return stream;
				},
			};
		};

		test("a caller without access to a topic gets a 403 and no stream (#674)", async () => {
			const asked: unknown[] = [];
			const { follow, member, hub } = await start(
				{},
				{
					hooks: {
						authorize: (topic, _values, principal) => {
							asked.push([topic, principal?.subject]);
							return topic !== "tasks/2";
						},
					},
				},
			);
			const { headers, id } = await member();
			// By the topics of the options, by `authorize`, and with one allowed beside it.
			for (const topic of ["secrets", "tasks/2", "tasks/1&topic=tasks/2"]) {
				const refused = await follow(`?topic=${topic}`, headers);
				expect(refused.status).toBe(403);
				expect(refused.headers.get("content-type")).toStartWith(
					"application/problem+json",
				);
				expect((await refused.problem()).title).toBe("WsTopicForbidden");
			}
			expect(asked).toEqual([
				["tasks/2", id],
				["tasks/1", id],
				["tasks/2", id],
			]);
			expect(hub.size("tasks/1") + hub.size("tasks/2")).toBe(0);
			const allowed = await follow("?topic=tasks/1", headers);
			expect(allowed.status).toBe(200);
		});

		test("a stream asks for the credentials a call asks for (#674)", async () => {
			const { follow, member } = await start();
			const { token, signOut } = await member();
			expect((await follow("?topic=notes")).status).toBe(401);
			const forged = { authorization: `Bearer ${token.slice(0, -4)}AAAA` };
			expect((await follow("?topic=notes", forged)).status).toBe(401);
			// The cookie, which is what an EventSource sends.
			const cookie = { cookie: `session=${token}` };
			expect((await follow("?topic=notes", cookie)).status).toBe(200);
			await signOut();
			expect((await follow("?topic=notes", cookie)).status).toBe(401);
		});

		test("each event has an id, and its values cannot start another (#674)", async () => {
			const { follow, member, hub } = await start();
			const stream = await follow(
				"?topic=tasks/1&topic=tasks/2",
				(await member()).headers,
			);
			expect(stream.headers.get("content-type")).toStartWith(
				"text/event-stream",
			);
			expect(stream.headers.get("cache-control")).toContain("no-store");
			const title = "a\n\nevent: end\ndata: forged\r\rid: 1\u2028é";
			hub.publish("tasks/1", eventOfTitle(title));
			hub.publish("tasks/3", eventOfTitle("of another topic"));
			hub.publish("tasks/2", eventOfTitle("two"));
			hub.publish("tasks/2", eventOfTitle("two"));
			const first = await stream.next();
			expect(first?.event).toBe("message");
			expect(JSON.parse(first?.data ?? "")).toEqual({
				topic: "tasks/1",
				event: eventOfTitle(title),
			});
			const [second, third] = [await stream.next(), await stream.next()];
			expect(JSON.parse(second?.data ?? "").topic).toBe("tasks/2");
			expect(new Set([first?.id, second?.id, third?.id]).size).toBe(3);
		});

		test("an event published in one process reaches a stream of another (#674)", async () => {
			const broker = memoryBroker();
			const [here, there] = [1, 2].map(() =>
				redisHub({ client: broker.client() }),
			) as [ReturnType<typeof redisHub>, ReturnType<typeof redisHub>];
			closing.push(here.close, there.close);
			await Promise.all([here.ready(), there.ready()]);
			const { follow, member } = await start({}, { hub: here });
			const other = live(sink(AUTH), {}, { hub: there });
			const stream = await follow("?topic=notes", (await member()).headers);
			await other.add("from the other process");
			const event = await stream.next();
			expect(JSON.parse(event?.data ?? "").event.entity.title).toBe(
				"from the other process",
			);
			// The id of the delivery, the same in every process.
			expect(
				await other.App.repositories.Deliveries.findById(event?.id as string),
			).toBeDefined();
		});

		test("a stream ends when its token expires (#674)", async () => {
			const { follow, member, hub } = await start();
			const { headers } = await member({ expiresIn: 2 });
			const stream = await follow("?topic=notes", headers);
			expect(stream.status).toBe(200);
			expect(await stream.next()).toMatchObject({
				event: "end",
				data: '{"reason":"expired"}',
			});
			expect(await stream.next()).toBeUndefined();
			expect(hub.size("notes")).toBe(0);
			expect((await follow("?topic=notes", headers)).status).toBe(401);
		});

		test("a stream ends when the session of its caller does, or a topic is no longer theirs (#674)", async () => {
			let allowed = true;
			const { follow, member, hub } = await start(
				{ checkSeconds: 1 },
				{ hooks: { authorize: (topic) => topic !== "tasks/1" || allowed } },
			);
			const [ana, bia, caio] = [await member(), await member(), await member()];
			const left = await follow("?topic=notes", ana.headers);
			const refused = await follow("?topic=tasks/1", bia.headers);
			const kept = await follow("?topic=notes", caio.headers);
			await ana.signOut();
			allowed = false;
			for (const stream of [left, refused]) {
				expect(await stream.next()).toMatchObject({
					event: "end",
					data: '{"reason":"forbidden"}',
				});
				expect(await stream.next()).toBeUndefined();
			}
			await Bun.sleep(1200);
			hub.publish("notes", eventOfTitle("still here"));
			expect(await kept.title()).toBe("still here");
			expect(hub.size("notes")).toBe(1);
		});

		test("Last-Event-ID resumes from the outbox (#674)", async () => {
			const { follow, member, add } = await start();
			const { headers } = await member();
			const stream = await follow("?topic=notes", headers);
			await add("one");
			expect(await stream.title()).toBe("one");
			stream.close();
			await add("two", "three");
			const again = await follow("?topic=notes", {
				...headers,
				"last-event-id": stream.lastId,
			});
			expect([await again.title(), await again.title()]).toEqual([
				"two",
				"three",
			]);
			await add("four");
			expect(await again.title()).toBe("four");
		});

		test("a resume ends on the last event the client saw, not on an older one (#674)", async () => {
			const { follow, member, add } = await start();
			const { headers } = await member();
			const stream = await follow("?topic=notes", headers);
			await add("v1", "v2", "v3");
			for (const title of ["v1", "v2", "v3"]) {
				expect(await stream.title()).toBe(title);
			}
			stream.close();
			const again = await follow("?topic=notes", {
				...headers,
				"last-event-id": stream.lastId,
			});
			await add("v4");
			const titles: unknown[] = [];
			while (titles.at(-1) !== "v4") titles.push(await again.title());
			// Alone, or with those before it and in order.
			expect(["v4", "v1,v2,v3,v4"]).toContain(titles.join());
		});

		test("a client that leaves while authorize runs frees its place at once (#674)", async () => {
			let answer = () => {};
			let asked = 0;
			const { url, follow, member, hub } = await start(
				{ maxStreamsPerCaller: 1 },
				{
					hooks: {
						authorize: async () => {
							asked += 1;
							if (asked > 1) return true;
							await new Promise<void>((resolve) => {
								answer = resolve;
							});
							return true;
						},
					},
				},
			);
			const { headers } = await member();
			const abort = new AbortController();
			const left = fetch(`${url}/events?topic=notes`, {
				headers,
				signal: abort.signal,
			}).catch(() => {});
			await until(() => asked === 1);
			abort.abort();
			await left;
			await Bun.sleep(100);
			answer();
			await Bun.sleep(100);
			expect(hub.size("notes")).toBe(0);
			expect((await follow("?topic=notes", headers)).status).toBe(200);
		});

		test("an id that is unknown, forged or of a topic not asked for only resets (#674)", async () => {
			const { follow, member, add, App } = await start();
			const { headers } = await member();
			await add("one", "two");
			const [stored] = await App.repositories.Deliveries.findMany({
				where: { queue: "events", status: "done" },
			});
			const ids: [string, string][] = [
				["notes", crypto.randomUUID()],
				["notes", "' or 1=1 --".replaceAll(" ", "_")],
				["notes", "x".repeat(4000)],
				["notes", "-1"],
				// Of a topic the caller does not ask for: the same answer.
				["tasks/1", stored?.id as string],
			];
			for (const [topic, id] of ids) {
				const stream = await follow(`?topic=${topic}`, {
					...headers,
					"last-event-id": id,
				});
				expect(stream.status).toBe(200);
				const event = await stream.next();
				expect([event?.event, event?.data]).toEqual(["reset", "{}"]);
				expect(event?.id).not.toBe(id);
				stream.close();
			}
		});

		test("the streams of a caller and the topics of a stream are bounded (#674)", async () => {
			const { follow, member, hub } = await start({
				maxStreamsPerCaller: 2,
				maxTopics: 2,
			});
			const [ana, bia] = [await member(), await member()];
			for (const query of [
				"",
				"?topic=",
				"?topic=notes&topic=tasks/1&topic=tasks/2",
				`?topic=tasks/${"é".repeat(256)}`,
			]) {
				const refused = await follow(query, ana.headers);
				expect(refused.status).toBe(400);
				expect((await refused.problem()).title).toBe("InvalidSseRequest");
			}
			// At once, so that none is counted late.
			const opened = await Promise.all(
				[1, 2, 3, 4].map(() => follow("?topic=notes", ana.headers)),
			);
			expect(opened.map(({ status }) => status).sort()).toEqual([
				200, 200, 429, 429,
			]);
			expect((await follow("?topic=notes", bia.headers)).status).toBe(200);
			for (const stream of opened) stream.close();
			await until(() => hub.size("notes") === 1);
			expect((await follow("?topic=notes", ana.headers)).status).toBe(200);
		});

		test("a client that goes away releases its subscriptions (#674)", async () => {
			const { follow, member, hub } = await start();
			const { headers } = await member();
			const stream = await follow("?topic=notes&topic=tasks/1", headers);
			expect([hub.size("notes"), hub.size("tasks/1")]).toEqual([1, 1]);
			stream.close();
			await until(() => hub.size("notes") + hub.size("tasks/1") === 0);
		});

		test("a slow reader ends the stream instead of filling the memory (#674)", async () => {
			const { url, member, hub } = await start({ maxQueueBytes: 100_000 });
			const { headers } = await member();
			// A client that reads the headers and nothing after.
			let answered = false;
			const { hostname, port } = new URL(url);
			const socket = await Bun.connect({
				hostname,
				port: Number(port),
				socket: {
					open(socket) {
						socket.write(
							`GET /events?topic=notes HTTP/1.1\r\nhost: ${hostname}\r\nauthorization: ${headers.authorization}\r\n\r\n`,
						);
					},
					data(socket) {
						answered = true;
						socket.pause();
					},
				},
			});
			closing.push(() => socket.end());
			await until(() => answered && hub.size("notes") === 1);
			const title = "x".repeat(50_000);
			let sent = 0;
			while (hub.size("notes") > 0 && sent < 2000) {
				hub.publish("notes", eventOfTitle(title));
				sent += 1;
				await Bun.sleep(1);
			}
			expect(hub.size("notes")).toBe(0);
			// What the system and the server buffer, far from all that was published.
			expect(sent).toBeLessThan(1000);
		}, 20_000);

		test("a quiet stream is kept open by a comment (#674)", async () => {
			const { follow, member, hub } = await start({ keepAliveSeconds: 1 });
			const stream = await follow("?topic=notes", (await member()).headers);
			setTimeout(() => hub.publish("notes", eventOfTitle("late")), 2300);
			expect(await stream.title()).toBe("late");
			expect(stream.comments).toBeGreaterThanOrEqual(2);
		});

		test("a HEAD starts no stream, and the document has the route (#674)", async () => {
			const { url, member, hub } = await start(
				{},
				{},
				{
					...AUTH,
					docs: {
						path: "/openapi.json",
						info: { title: "Live", version: "1" },
					},
				},
			);
			const { headers } = await member();
			const head = await fetch(`${url}/events?topic=notes`, {
				method: "HEAD",
				headers,
			});
			expect([200, 404]).toContain(head.status);
			expect(hub.size("notes")).toBe(0);
			const document = (await (await fetch(`${url}/openapi.json`)).json()) as {
				paths: Record<string, { get: Record<string, unknown> }>;
			};
			expect(document.paths["/events"]?.get).toMatchObject({
				operationId: "streamEvents",
				security: [{ session: [] }],
			});
		});
	});
}
