import { describe, expect, test } from "bun:test";
import { jwtOf, stageDescriptionOf } from "@afora/core/adapters";
import { hono } from "../../hono/src/index";
import {
	type SseOptions,
	sse,
	type TopicAuthorizer,
	type WsHub,
	wsHub,
} from "../src/index";
import { fakeSocket, realtime } from "./fixture";
import { AUTH, follow, live } from "./sse-fixture";

const options: SseOptions = {
	path: "/events",
	topics: ["notes"],
	publisher: "live",
};

describe("the sse stage", () => {
	test("refuses options it cannot use (#674)", () => {
		const bad: [object, string][] = [
			[{ path: "events" }, "sse.path"],
			[{ path: "/events/{id}" }, "sse.path"],
			[{ topics: [] }, "sse.topics"],
			[{ topics: ["a//b"] }, "sse.topics"],
			[{ publisher: "" }, "sse.publisher"],
			[{ access: { tenant: { context: "teamId" } } }, "sse.access"],
			[{ access: { public: false } }, "sse.access"],
			[{ resume: { queue: "" } }, "sse.resume"],
			[{ maxQueueBytes: 0 }, "sse.maxQueueBytes"],
			[{ keepAliveSeconds: 3_000_000 }, "sse.keepAliveSeconds"],
			[{ token: "query" }, 'no option "token"'],
		];
		for (const [given, reason] of bad) {
			expect(() => sse({ ...options, ...given } as SseOptions)).toThrow(reason);
		}
	});

	test("an sse stream asks for the second factor (#668)", async () => {
		const app = live(hono(AUTH), { access: { secondFactor: true } });
		const { fetch } = app.build() as unknown as {
			fetch(request: Request): Response;
		};
		const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch });
		const url = `http://127.0.0.1:${server.port}/events?topic=notes`;
		try {
			const ana = await app.member();
			const refused = await follow(url, ana.headers);
			expect(refused.status).toBe(403);
			expect(await refused.problem()).toMatchObject({
				title: "SecondFactorRequired",
			});
			const token = await jwtOf({
				secret: { env: "AFORA_SSE_TEST_SECRET" },
			}).sign({
				subject: ana.id,
				scopes: [],
				claims: { ver: 0 },
				secondFactor: true,
			});
			const stream = await follow(url, { authorization: `Bearer ${token}` });
			expect(stream.status).toBe(200);
			stream.close();
		} finally {
			server.stop(true);
		}
	});

	test("says at build that its publisher is no hub, or that there is no outbox (#674)", () => {
		expect(() => live(hono(AUTH), { publisher: "none" }).build()).toThrow(
			"is not a hub",
		);
		expect(() => live(hono(AUTH)).build()).not.toThrow();
	});

	test("is described by its options, and by its hooks when it has some (#674)", () => {
		expect(stageDescriptionOf(sse(options))).toEqual({
			kind: "transform",
			name: "sse",
			options: { ...options },
		});
		expect(
			stageDescriptionOf(sse(options, { authorize: () => true })),
		).toMatchObject({ kind: "transform", hooks: true });
	});

	test("a WebSocket session gives authorize its principal, as a stream does (#674)", async () => {
		const seen: unknown[] = [];
		const authorize: TopicAuthorizer = (topic, _values, principal) => {
			seen.push([topic, principal?.subject]);
			return true;
		};
		const { endpoint } = realtime();
		const session = endpoint.session(fakeSocket(), {
			hub: wsHub(),
			authorize,
			principal: { subject: "ana", scopes: [] },
		});
		await session.message('{"subscribe":"posts/1"}');
		expect(seen).toEqual([["posts/1", "ana"]]);
	});

	test("a push has the id of its delivery only when it comes from an outbox (#674)", () => {
		const hub = wsHub();
		const socket = fakeSocket();
		hub.subscribe("notes", socket);
		const event = {
			name: "added",
			operation: "add",
			command: "Notes",
			entity: {},
		};
		hub.publish("notes", event);
		hub.publish("notes", event, { id: "d1", attempt: 1 });
		expect(socket.sent).toEqual([
			{ topic: "notes", event },
			{ topic: "notes", event, eventId: "d1" },
		]);
	});
});

describe("a resume on a hub that is not connected yet (#674)", () => {
	/** A hub whose connection takes `ms`, or never comes. */
	const slow = (ms: number | undefined): WsHub =>
		({
			...wsHub(),
			ready: () =>
				ms === undefined ? new Promise<void>(() => {}) : Bun.sleep(ms),
		}) as WsHub;
	const resumed = async (hub: WsHub, meanwhile: "early" | "late") => {
		const app = live(hono(AUTH), {}, { hub });
		const { headers } = await app.member();
		await app.add("one");
		const [stored] = await app.App.repositories.Deliveries.findMany({
			where: { queue: "events", status: "done" },
		});
		const { fetch } = app.build() as {
			fetch(request: Request): Promise<Response>;
		};
		const opening = fetch(
			new Request("http://localhost/events?topic=notes", {
				headers: { ...headers, "last-event-id": stored?.id as string },
			}),
		);
		if (meanwhile === "early") {
			// Published by another process: in the outbox, and not on this hub.
			await Bun.sleep(50);
			await live(hono(AUTH), {}, { provider: app.provider }).add("two");
		}
		const reader = (await opening).body?.getReader();
		let text = "";
		while (!text.includes("data:")) {
			text += new TextDecoder().decode((await reader?.read())?.value);
		}
		await reader?.cancel();
		return text;
	};

	test("what is published before it hears the others is read from the outbox (#674)", async () => {
		expect(await resumed(slow(300), "early")).toContain('"title":"two"');
	});

	test("one that does not connect in time resets (#674)", async () => {
		expect(await resumed(slow(undefined), "late")).toContain("event: reset");
	});
});
