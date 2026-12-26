import { describe, expect, test } from "bun:test";
import { stageDescriptionOf } from "@afora/core/adapters";
import { hono } from "../../hono/src/index";
import {
	type SseOptions,
	sse,
	type TopicAuthorizer,
	wsHub,
} from "../src/index";
import { fakeSocket, realtime } from "./fixture";
import { AUTH, live } from "./sse-fixture";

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
