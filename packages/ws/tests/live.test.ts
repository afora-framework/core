import { afterEach, describe, expect, test } from "bun:test";
import {
	blueprintOf,
	clientOf,
	contractOf,
	fetchTransport,
	handlerTransport,
	listOf,
} from "@afora/core/client";
import type { LiveLink } from "@afora/core/experimental";
import { hono } from "../../hono/src/index";
import {
	type ClientSocket,
	eventStreamLink,
	webSocketLink,
} from "../src/client";
import { type WsHub, wsHub } from "../src/index";
import { redisHub } from "../src/redis";
import { memoryBroker } from "./broker";
import { as, HTTP, shop } from "./live-fixture";
import { until } from "./sse-fixture";

// #369: a client follows the answer of a query, and learns nothing else.

const page = blueprintOf((ctx) => ({
	items: listOf(
		blueprintOf((ctx) => ({
			id: ctx.string,
			memberId: ctx.string,
			shopId: ctx.string,
			title: ctx.string,
			status: ctx.string,
			createdAt: ctx.string,
			updatedAt: ctx.optionalOf(ctx.string),
		})),
	),
	total: ctx.integer,
	limit: ctx.integer,
	offset: ctx.integer,
}));
const live = { topics: ["orders"] };
const nothing = blueprintOf(() => ({}));
const contracts = {
	open: contractOf({
		name: "ListOpen",
		route: { method: "get", path: "/open" },
		blueprint: blueprintOf((ctx) => ({ status: ctx.string })),
		response: page,
		live,
	}),
	mine: contractOf({
		name: "ListMine",
		route: { method: "get", path: "/mine" },
		blueprint: nothing,
		response: page,
		live,
	}),
	shop: contractOf({
		name: "ListShop",
		route: { method: "get", path: "/shop" },
		blueprint: nothing,
		response: page,
		live,
	}),
};

type Shop = ReturnType<typeof shop>;
type Headers = Record<string, string>;

/** A socket to a session of `app`, in this process; `cut` loses the connection. */
function socketTo(app: Shop, headers: Headers) {
	const listeners: Record<string, ((event: { data?: unknown }) => void)[]> = {};
	const emit = (type: string, event = {}) => {
		for (const listener of listeners[type] ?? []) listener(event);
	};
	const session = app
		.socket()
		.session(
			{ send: (data) => queueMicrotask(() => emit("message", { data })) },
			{ hub: app.hub, values: headers },
		);
	setTimeout(() => emit("open"), 0);
	const cut = () => {
		session.close();
		emit("close");
	};
	const socket: ClientSocket = {
		send: (text) => void session.message(text),
		close: cut,
		addEventListener(type, listener) {
			listeners[type] = [...(listeners[type] ?? []), listener];
		},
	};
	return { socket, cut };
}

interface Followed {
	readonly answers: string[][];
	readonly failure: () => unknown;
	readonly stop: () => void;
}

/** Follows `query`, keeping the titles of each answer. */
function followed(
	query: AsyncIterable<{ items: readonly { title: string }[] }>,
	stop: () => void,
): Followed {
	const answers: string[][] = [];
	let failure: unknown;
	void (async () => {
		for await (const { items } of query) {
			answers.push(items.map(({ title }) => title).sort());
		}
	})().catch((error) => {
		failure = error;
	});
	return { answers, failure: () => failure, stop };
}

/** The time in which a signal that should not come would have. */
const quiet = () => Bun.sleep(150);

const LINKS = {
	"server-sent events": (app: Shop, headers: Headers) => {
		const cuts: (() => void)[] = [];
		const handler = app.build() as {
			fetch(request: Request): Promise<Response>;
		};
		const http = handlerTransport(handler, { headers });
		return {
			link: eventStreamLink({ path: "/events", retryMs: 20 }),
			// The connection of a stream breaks, not that of a call.
			transport: {
				async send(request: Parameters<typeof http.send>[0]) {
					const response = await http.send(request);
					if (!request.path.startsWith("/events") || !response.ok) {
						return response;
					}
					const { readable, writable } = new TransformStream();
					const cut = new AbortController();
					cuts.push(() => cut.abort());
					response.body
						?.pipeTo(writable, { signal: cut.signal })
						.catch(() => {});
					return new Response(readable, response);
				},
			},
			cut: () => {
				for (const cut of cuts.splice(0)) cut();
			},
		};
	},
	"a WebSocket": (app: Shop, headers: Headers) => {
		const cuts: (() => void)[] = [];
		return {
			link: webSocketLink({
				connect() {
					const { socket, cut } = socketTo(app, headers);
					cuts.push(cut);
					return socket;
				},
				retryMs: 20,
			}),
			transport: handlerTransport(
				app.build() as { fetch(request: Request): Promise<Response> },
				{ headers },
			),
			cut: () => {
				for (const cut of cuts.splice(0)) cut();
			},
		};
	},
};

for (const [name, connect] of Object.entries(LINKS)) {
	describe(`live queries over ${name}`, () => {
		const stops: (() => void)[] = [];
		afterEach(() => {
			for (const stop of stops.splice(0)) stop();
		});
		const clientFor = (app: Shop, headers: Headers = {}) => {
			const { link, transport, cut } = connect(app, headers);
			const api = clientOf(contracts, { transport, live: link });
			const follow = (key: keyof typeof contracts, input: object = {}) => {
				const abort = new AbortController();
				const stop = () => abort.abort();
				stops.push(stop);
				const start = api[key].live as (
					input: object,
					options: object,
				) => ReturnType<typeof api.mine.live>;
				return followed(start(input, { signal: abort.signal }), stop);
			};
			return { api, follow, cut };
		};

		test("a followed list gives the change of a create of another client, and nothing for one it may not read (#369)", async () => {
			const app = shop(hono(HTTP));
			const ana = clientFor(app, await as("ana")).follow("mine");
			const bia = clientFor(app, await as("bia")).follow("mine");
			await until(() => ana.answers.length + bia.answers.length === 2);
			await app.place("for ana", { memberId: "ana" });
			await until(() => ana.answers.length === 2);
			await quiet();
			expect(ana.answers).toEqual([[], ["for ana"]]);
			expect(bia.answers).toEqual([[]]);
		});

		test("an event of another tenant is not told, not even as a signal (#369)", async () => {
			const app = shop(hono(HTTP), {
				// Whoever wrote this lets every session follow the topic itself.
				options: { topics: ["orders"] },
			});
			const north = clientFor(app, await as("ana", "north")).follow("shop");
			const south = clientFor(app, await as("ana", "south")).follow("shop");
			await until(() => north.answers.length + south.answers.length === 2);
			await app.place("of the north", { shopId: "north" });
			await until(() => north.answers.length === 2);
			await quiet();
			expect(north.answers).toEqual([[], ["of the north"]]);
			expect(south.answers).toEqual([[]]);
		});

		test("a row that stops matching leaves the answer, and is not heard of again (#369)", async () => {
			const app = shop(hono(HTTP));
			const id = await app.place("one");
			await app.place("two");
			const open = clientFor(app).follow("open", { status: "open" });
			await until(() => open.answers.length === 1);
			await app.run("update", { id, status: "closed" });
			await until(() => open.answers.length === 2);
			await app.run("update", { id, title: "a secret of a closed order" });
			await app.run("delete", { id });
			await quiet();
			expect(open.answers).toEqual([["one", "two"], ["two"]]);
		});

		test("a caller the query refuses gets its error, and nothing is followed (#369)", async () => {
			const app = shop(hono(HTTP));
			const nobody = clientFor(app).follow("mine");
			const without = clientFor(app, await as("ana", "north", { scopes: [] }));
			const refused = without.follow("shop");
			const invalid = clientFor(app).follow("open", { status: "open" });
			await until(
				() =>
					nobody.failure() !== undefined &&
					refused.failure() !== undefined &&
					invalid.answers.length === 1,
			);
			expect(nobody.failure()).toMatchObject({ details: { status: 401 } });
			expect(refused.failure()).toMatchObject({ details: { status: 403 } });
			invalid.stop();
			await until(() => app.hub.size("orders") === 0);
		});

		test("a client that lost its connection reads again (#369)", async () => {
			const app = shop(hono(HTTP));
			const { follow, cut } = clientFor(app);
			const open = follow("open", { status: "open" });
			await until(() => open.answers.length === 1);
			cut();
			await app.place("while away");
			await until(() => open.answers.at(-1)?.length === 1);
			await until(() => app.hub.size("orders") === 1);
			await app.place("back");
			await until(() => open.answers.at(-1)?.length === 2);
		});

		test("who stops leaves the hub, by the signal or by the end of the loop (#369)", async () => {
			const app = shop(hono(HTTP));
			const { api, follow } = clientFor(app);
			const open = follow("open", { status: "open" });
			await until(() => open.answers.length === 1);
			for await (const { total } of api.open.live({ status: "open" })) {
				expect(total).toBe(0);
				expect(app.hub.size("orders")).toBe(2);
				break;
			}
			open.stop();
			await until(() => app.hub.size("orders") === 0);
		});

		test("only the read that opens a query counts in the limits of its caller (#369)", async () => {
			const app = shop(hono(HTTP), {
				options: { checkSeconds: 1 },
				limits: [{ max: 3, per: "subject", window: { hours: 1 } }],
			});
			const { api, follow } = clientFor(app, await as("ana"));
			// The read that opens the query, and the one of the client itself.
			const mine = follow("shop");
			await until(() => mine.answers.length === 1);
			for (let index = 0; index < 8; index += 1) {
				await app.place(`theirs ${index}`, { shopId: "south" });
				await Bun.sleep(30);
			}
			// The checks, with no event, do not count either.
			await Bun.sleep(1200);
			expect([mine.answers.length, mine.failure()]).toEqual([1, undefined]);
			expect((await api.shop({})).total).toBe(0);
			expect(api.shop({})).rejects.toThrow();
		}, 10_000);

		test("an event stored in one process reaches the query followed in another (#369)", async () => {
			const broker = memoryBroker();
			const [here, there] = [1, 2].map(() =>
				redisHub({ client: broker.client() }),
			) as [ReturnType<typeof redisHub>, ReturnType<typeof redisHub>];
			stops.push(here.close, there.close);
			const app = shop(hono(HTTP), { hub: here });
			const other = shop(hono(HTTP), { hub: there, provider: app.provider });
			const mine = clientFor(app, await as("ana")).follow("mine");
			await until(() => mine.answers.length === 1);
			await other.place("from the other process");
			await until(() => mine.answers.length === 2);
			expect(mine.answers[1]).toEqual(["from the other process"]);
		});
	});
}

describe("the work of live queries", () => {
	const encoded = (query: string) =>
		`/events?live=${encodeURIComponent(query)}`;
	const OPEN = 'ListOpen:{"status":"open"}';

	/** Follows with the stream itself, counting the events `live`. */
	const signals = async (app: Shop, query: string, headers: Headers = {}) => {
		const response = await (
			app.build() as { fetch(request: Request): Promise<Response> }
		).fetch(
			new Request(`http://localhost${query}`, {
				headers,
			}),
		);
		const seen: string[] = [];
		const reader = response.body?.getReader();
		void (async () => {
			const decoder = new TextDecoder();
			for (;;) {
				const read = await reader?.read();
				if (!read || read.done) return;
				seen.push(decoder.decode(read.value));
			}
		})().catch(() => {});
		return {
			response,
			seen,
			told: () => seen.join("").split("event: live").length - 1,
			stop: () => void reader?.cancel(),
		};
	};

	test("a burst of events is read once now and once after (#369)", async () => {
		const app = shop(hono(HTTP), { options: { live: { everyMs: 300 } } });
		const stream = await signals(app, encoded(OPEN));
		const before = app.reads();
		await app.place("first");
		for (let index = 0; index < 100; index += 1) {
			app.hub.publish("orders", { name: "placed" } as never);
		}
		await until(() => stream.told() === 1);
		await Bun.sleep(450);
		expect(app.reads() - before).toBeLessThanOrEqual(3);
		expect(stream.told()).toBe(1);
		stream.stop();
	});

	test("the queries of many clients are read a few at a time (#369)", async () => {
		const app = shop(hono(HTTP), {
			options: { live: { everyMs: 1, maxReads: 3 } },
			readMs: 5,
		});
		const streams = await Promise.all(
			Array.from({ length: 30 }, () => signals(app, encoded(OPEN))),
		);
		await app.place("one");
		await until(() => streams.every(({ told }) => told() === 1));
		expect(app.mostReads()).toBeLessThanOrEqual(3);
		for (const { stop } of streams) stop();
	});

	test("an event of a topic the caller may follow is told with no read, but not to a query with a context (#369)", async () => {
		const app = shop(hono(HTTP), { options: { topics: ["orders"] } });
		const open = await signals(app, encoded(OPEN));
		const mine = await signals(app, encoded("ListMine"), await as("bia"));
		const before = app.reads();
		await app.place("closed", { status: "closed" });
		await until(() => open.told() === 1);
		await quiet();
		expect(mine.told()).toBe(0);
		// That of `ListMine` alone.
		expect(app.reads() - before).toBe(1);
		open.stop();
		mine.stop();
	});

	test("a query ends when its caller may no longer ask it, with no event (#369)", async () => {
		const app = shop(hono(HTTP), { options: { checkSeconds: 1 } });
		const stream = await signals(
			app,
			encoded("ListMine"),
			await as("ana", "north", { expiresIn: 2 }),
		);
		await until(() => stream.seen.join("").includes("event: end"));
		expect(app.hub.size("orders")).toBe(0);
	});

	test("a query ends when its access is lost, whatever status the output gives the refusal (#369)", async () => {
		const app = shop(hono(HTTP), {
			statuses: { Forbidden: 404, Unauthenticated: 404 },
		});
		const endpoint = app.socket();
		const open = async (values: Headers) => {
			const sent: unknown[] = [];
			const session = endpoint.session(
				{ send: (text) => sent.push(JSON.parse(text)) },
				{ hub: app.hub, values },
			);
			await session.message(JSON.stringify({ id: 1, live: "ListShop" }));
			return sent;
		};
		const values = await as("ana");
		const all = [await open(values), await open({ ...values })];
		expect(app.hub.size("orders")).toBe(2);
		// One lost the scope, and the other its session.
		Object.assign(values, await as("ana", "north", { scopes: [] }));
		all.push(await open(await as("ana", "north", { expiresIn: 1 })));
		await Bun.sleep(1100);
		await app.place("after");
		const [scope, still, expired] = all;
		await until(() => app.hub.size("orders") === 1);
		await quiet();
		const end = [
			{ id: 1, live: "1" },
			{ live: "1", end: "forbidden" },
		];
		expect([scope, expired]).toEqual([end, end]);
		expect(still).toEqual([{ id: 1, live: "1" }, { live: "1" }]);
	}, 10_000);

	test("what is not a live query is refused, whether it exists or not (#369)", async () => {
		const app = shop(hono(HTTP));
		for (const query of [
			"CreateOrder",
			"Nope",
			"ListOpen:nope",
			"ListOpen:[]",
			":{}",
		]) {
			const { response } = await signals(app, encoded(query));
			expect([query, response.status]).toEqual([query, 400]);
		}
		// Its input is refused as the call refuses it.
		const { response, seen } = await signals(app, encoded("ListOpen"));
		expect(response.status).toBe(400);
		await until(() => seen.length > 0);
		expect(seen.join("")).toContain("InvalidUseCaseInput");
		expect(app.hub.size("orders")).toBe(0);
	});

	test("an application that did not ask has no live query (#369)", async () => {
		const app = shop(hono(HTTP), {
			options: { live: false, topics: ["orders"] },
			socket: false,
		});
		const { response } = await signals(app, encoded(OPEN));
		expect(response.status).toBe(400);
		const sent: { problem?: { status: number } }[] = [];
		const session = app
			.socket()
			.session(
				{ send: (text) => sent.push(JSON.parse(text)) },
				{ hub: app.hub },
			);
		await session.message('{"live":"ListOpen","input":{"status":"open"}}');
		expect(sent[0]?.problem?.status).toBe(400);
		const { useCases } = app.App.describe();
		expect(useCases.ListOpen?.live).toBeUndefined();
	});

	test("the topics are in describe() and the contracts (#369)", async () => {
		const app = shop(hono({ ...HTTP, contracts: { access: "all" } }));
		const { useCases } = app.App.describe();
		expect(useCases.ListOpen?.live).toEqual({
			topics: ["orders"],
			derived: true,
		});
		expect(useCases.CreateOrder?.live).toBeUndefined();
		const { fetch } = app.build() as {
			fetch(request: Request): Promise<Response>;
		};
		const served = (await (
			await fetch(new Request("http://localhost/.afora/contracts"))
		).json()) as { useCases: Record<string, { live?: unknown }> };
		expect(served.useCases.ListOpen?.live).toEqual({ topics: ["orders"] });
	});

	test("over a real server, a stream that says nothing is taken for lost (#369)", async () => {
		let opened = 0;
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				if (!request.url.includes("/events")) {
					return Response.json({ items: [], total: 0, limit: 1, offset: 0 });
				}
				opened += 1;
				return new Response(
					new ReadableStream({
						start: (controller) =>
							controller.enqueue(new TextEncoder().encode("id: 1\n\n")),
					}),
					{ headers: { "content-type": "text/event-stream" } },
				);
			},
		});
		const link: LiveLink = eventStreamLink({
			path: "/events",
			idleMs: 50,
			retryMs: 10,
		});
		const abort = new AbortController();
		const api = clientOf(contracts, {
			transport: fetchTransport({ baseUrl: server.url.href }),
			live: link,
		});
		const mine = followed(api.mine.live({}, { signal: abort.signal }), () =>
			abort.abort(),
		);
		await until(() => opened >= 2 && mine.answers.length >= 2);
		mine.stop();
		await server.stop(true);
	});

	test("a stream does not wait for its hub once for each query (#369)", async () => {
		const hub = {
			...wsHub(),
			ready: () => Bun.sleep(300),
		} as WsHub;
		const app = shop(hono(HTTP), { hub });
		const many = Array.from(
			{ length: 10 },
			(_, index) =>
				`live=${encodeURIComponent(`ListOpen:{"status":"${index}"}`)}`,
		);
		const started = performance.now();
		const { response, stop } = await signals(app, `/events?${many.join("&")}`);
		expect(response.status).toBe(200);
		expect(performance.now() - started).toBeLessThan(1500);
		expect(hub.size("orders")).toBe(10);
		stop();
		await until(() => hub.size("orders") === 0);
		// One that fails leaves none of the others behind.
		const failed = await signals(
			app,
			`/events?${many.join("&")}&live=ListMine`,
		);
		expect(failed.response.status).toBe(401);
		await until(() => hub.size("orders") === 0);
	});

	test("a hub is left when a query fails to open (#369)", async () => {
		const hub: WsHub = wsHub();
		const app = shop(hono(HTTP), { hub });
		const { response } = await signals(app, encoded("ListMine"));
		expect(response.status).toBe(401);
		expect(hub.size("orders")).toBe(0);
	});
});
