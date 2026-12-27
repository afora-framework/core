import { afterEach, describe, expect, test } from "bun:test";
import type { OperationDescriptor } from "@afora/core/adapters";
import {
	blueprintOf,
	clientOf,
	contractOf,
	fetchTransport,
} from "@afora/core/client";
import { hono } from "../../hono/src/index";
import {
	type ClientSocket,
	eventStreamLink,
	webSocketLink,
} from "../src/client";
import { wsHub } from "../src/index";
import { type FollowedQuery, liveQueriesOf } from "../src/live";
import { HTTP, shop } from "./live-fixture";
import { until } from "./sse-fixture";

// #369: the reads of live queries share a few places, and no caller, and no
// code of the application that never answers, keeps them from the others.

const operation = { errors: [] } as unknown as OperationDescriptor;
const never = () => new Promise<never>(() => {});

/** Follows queries of a topic `t` that `read` answers, with short time limits. */
function followerWith(
	live: Parameters<typeof liveQueriesOf>[0],
	settings: { checkMs?: number; timeoutMs?: number } = {},
) {
	const hub = wsHub();
	const follow = liveQueriesOf(live, {
		checkMs: 60_000,
		statuses: {},
		...settings,
	});
	return {
		hub,
		follow: (
			read: () => Promise<unknown>,
			given: Partial<FollowedQuery> = {},
		) =>
			follow(hub, {
				operation,
				topics: ["t"],
				read,
				told: async () => false,
				changed: () => {},
				ended: () => {},
				signal: new AbortController().signal,
				...given,
			}),
	};
}

describe("the queue of the reads", () => {
	test("who is gone leaves it at once, and is not read (#369)", async () => {
		const { hub, follow } = followerWith({ maxReads: 1 });
		let finish = () => {};
		const first = follow(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const gone = new AbortController();
		let reads = 0;
		const waiting = Array.from({ length: 100 }, () =>
			follow(
				async () => {
					reads += 1;
				},
				{ signal: gone.signal },
			),
		);
		const other = follow(async () => 1);
		await Bun.sleep(5);
		gone.abort();
		// Told now, with the place still taken.
		const ends = await Promise.allSettled(waiting);
		expect(ends.every(({ status }) => status === "rejected")).toBe(true);
		expect(hub.size("t")).toBe(2);
		finish();
		await Promise.all([first, other]);
		expect(reads).toBe(0);
	});

	test("one session or stream holds half of the places at most (#369)", async () => {
		const { follow } = followerWith({ maxReads: 4 });
		const { signal } = new AbortController();
		let slow = 0;
		for (let index = 0; index < 10; index += 1) {
			void follow(
				() => {
					slow += 1;
					return never();
				},
				{ signal },
			).catch(() => {});
		}
		await Bun.sleep(5);
		expect(slow).toBe(2);
		await follow(async () => 1);
		// With one place, it is for whoever comes first.
		await followerWith({ maxReads: 1 }).follow(async () => 1);
	});

	test("a read past its time keeps its place until it settles (#369)", async () => {
		const { follow } = followerWith({ maxReads: 2 }, { timeoutMs: 20 });
		let running = 0;
		const finish: (() => void)[] = [];
		const slow = () =>
			new Promise<void>((resolve) => {
				running += 1;
				finish.push(() => {
					running -= 1;
					resolve();
				});
			});
		const all = Array.from({ length: 6 }, () => follow(slow));
		const ends = Promise.allSettled(all);
		expect(await all[0]?.catch(String)).toContain("too long");
		await Bun.sleep(60);
		expect(running).toBe(2);
		for (let index = 0; index < 6; index += 1) {
			await until(() => finish.length > index);
			expect(running).toBeLessThanOrEqual(2);
			finish[index]?.();
		}
		await ends;
	});

	test("an authorize that never answers is a failed check, and ends the query (#369)", async () => {
		const { hub, follow } = followerWith(
			{ everyMs: 1 },
			{ checkMs: 20, timeoutMs: 10 },
		);
		let asked = 0;
		const ends: string[] = [];
		const query = await follow(async () => 1, {
			told: () => (++asked === 1 ? Promise.resolve(false) : never()),
			ended: (reason) => ends.push(reason),
		});
		query.start();
		await until(() => ends.length === 1);
		expect(ends).toEqual(["failed"]);
		expect(hub.size("t")).toBe(0);
		// At the opening, it is a refusal.
		expect(
			await follow(async () => 1, { told: never }).catch(String),
		).toContain("too long");
		expect(hub.size("t")).toBe(0);
	});

	test("the queries of a session that closed are not read (#369)", async () => {
		const app = shop(hono(HTTP), {
			readMs: 20,
			options: { live: { maxReads: 2 } },
		});
		const endpoint = app.socket();
		const sessions = Array.from({ length: 5 }, () => {
			const session = endpoint.session({ send() {} }, { hub: app.hub });
			for (let id = 0; id < 100; id += 1) {
				void session.message(
					JSON.stringify({ id, live: "ListOpen", input: { status: "open" } }),
				);
			}
			return session;
		});
		await Bun.sleep(5);
		for (const session of sessions) session.close();
		await until(() => app.hub.size("orders") === 0);
		await Bun.sleep(100);
		expect(app.reads()).toBeLessThanOrEqual(10);
	});
});

describe("a stream that waits for its first read", () => {
	const query = `/events?live=${encodeURIComponent('ListOpen:{"status":"open"}')}`;

	test("is not taken for a slow one (#369)", async () => {
		const app = shop(hono(HTTP), {
			readMs: 700,
			options: { keepAliveSeconds: 1, live: { maxReads: 1 } },
		});
		const handler = app.build() as {
			fetch(request: Request): Promise<Response>;
		};
		// Each is read as soon as it opens: the last ones wait over 2 seconds.
		const first = await Promise.all(
			Array.from({ length: 5 }, async () => {
				const { body } = await handler.fetch(
					new Request(`http://localhost${query}`),
				);
				const reader = body?.getReader();
				const { value } = (await reader?.read()) ?? {};
				void reader?.cancel();
				return new TextDecoder().decode(value);
			}),
		);
		expect(first.join("")).not.toContain("slow");
	}, 15_000);

	test("leaves the queue when its client goes away (#369)", async () => {
		const app = shop(hono(HTTP), {
			readMs: 300,
			options: { live: { maxReads: 1 } },
		});
		const handler = app.build() as {
			fetch(request: Request): Promise<Response>;
		};
		const gone = new AbortController();
		for (let index = 0; index < 5; index += 1) {
			void Promise.resolve(
				handler.fetch(
					new Request(`http://localhost${query}`, { signal: gone.signal }),
				),
			).catch(() => {});
		}
		await until(() => app.hub.size("orders") === 5);
		gone.abort();
		await until(() => app.hub.size("orders") === 0, 200);
		await Bun.sleep(500);
		expect(app.reads()).toBe(1);
	});
});

describe("a link that has no connection", () => {
	const contracts = {
		q: contractOf({
			name: "Q",
			route: { method: "get", path: "/q" },
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ n: ctx.integer })),
			live: { topics: ["t"] },
		}),
	};
	const servers: { stop(now?: boolean): unknown }[] = [];
	afterEach(() => {
		for (const server of servers.splice(0)) server.stop(true);
	});

	test("says so, over a stream and over a socket (#369)", async () => {
		const server = Bun.serve({
			port: 0,
			fetch: () => new Response("no", { status: 401 }),
		});
		servers.push(server);
		for (const baseUrl of [server.url.origin, "http://127.0.0.1:1"]) {
			const connect = () =>
				new WebSocket(baseUrl.replace("http", "ws")) as ClientSocket;
			for (const link of [
				eventStreamLink({ path: "/events" }),
				webSocketLink({ connect }),
			]) {
				const api = clientOf(contracts, {
					transport: fetchTransport({ baseUrl }),
					live: link,
				});
				const query = api.q.live({})[Symbol.asyncIterator]();
				expect(await query.next().catch(({ name }) => name)).toBe(
					"ContractCallFailed",
				);
			}
		}
	});

	/** A socket of a server that answers until it is `quiet`. */
	const socketOf = () => {
		const listeners: Record<string, ((event: { data?: unknown }) => void)[]> =
			{};
		const state = { quiet: false, closed: false, sent: [] as string[] };
		const emit = (type: string, event = {}) => {
			for (const listener of listeners[type] ?? []) listener(event);
		};
		const socket: ClientSocket = {
			send(text) {
				state.sent.push(text);
				const { id, live, unfollow } = JSON.parse(text);
				if (state.quiet) return;
				queueMicrotask(() =>
					emit("message", {
						data: JSON.stringify(
							live ? { id, live: "1" } : { id: null, unfollowed: unfollow },
						),
					}),
				);
			},
			close() {
				state.closed = true;
			},
			addEventListener(type, listener) {
				listeners[type] = [...(listeners[type] ?? []), listener];
			},
		};
		setTimeout(() => emit("open"), 0);
		return { state, socket };
	};

	test("notices a socket that says nothing any more, and not one that is only quiet (#369)", async () => {
		const sockets: ReturnType<typeof socketOf>[] = [];
		const link = webSocketLink({
			connect() {
				sockets.push(socketOf());
				return sockets.at(-1)?.socket as ClientSocket;
			},
			idleMs: 60,
		});
		const over = new AbortController();
		let settled = false;
		const following = link
			.follow({
				contract: "Q",
				input: {},
				signal: over.signal,
				ready() {},
				changed() {},
			} as never)
			.then(() => {
				settled = true;
			});
		await Bun.sleep(300);
		expect([settled, sockets.length]).toEqual([false, 1]);
		const [first] = sockets;
		if (first) first.state.quiet = true;
		await until(() => settled, 500);
		expect(first?.state.closed).toBe(true);
		await following;
	});
});
