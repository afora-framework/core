import { describe, expect, test } from "bun:test";
import { blueprintOf, inMemoryProvider, outputOf } from "@afora/core";
import { roomsOf, websocket, wsHub } from "../src/index";
import { redisHub } from "../src/redis";
import { memoryBroker } from "./broker";
import { Cursor, office, person, until } from "./rooms-fixture";

const ana = person("ana");
const quiet = () => Bun.sleep(150);

describe("joining a room", () => {
	test("a caller without access to the entity cannot join, nor read who is there (#672)", async () => {
		const app = office();
		const id = await app.doc("ana");
		const room = `docs/${id}`;
		const owner = app.connect(ana);
		expect(await owner.ask({ join: room, state: { cursor: 1 } })).toMatchObject(
			{
				joined: room,
				count: 1,
				members: [{ member: { name: "ana" }, state: { cursor: 1 } }],
			},
		);
		for (const [caller, status] of [
			[person("bia"), 404],
			[null, 401],
			[undefined, 401],
		] as const) {
			const other = app.connect(caller);
			for (const verb of ["join", "presence", "count"]) {
				const state = verb === "join" ? { state: { cursor: 1 } } : {};
				const reply = await other.ask({ [verb]: room, ...state });
				expect([verb, reply.problem?.status]).toEqual([verb, status]);
				expect(JSON.stringify(reply)).not.toContain("ana");
			}
			expect(
				(await other.ask({ update: room, state: { cursor: 2 } })).problem,
			).toMatchObject({ title: "NotInRoom", status: 409 });
		}
		await quiet();
		expect(await app.rooms.count(room)).toBe(1);
		expect(owner.pushes(room)).toEqual([]);
	});

	test("a room that is not declared, or a bad name, is refused (#672)", async () => {
		const app = office();
		const ana_ = app.connect(ana);
		for (const room of ["nope", "docs", "docs/", "docs/1/2", "docs/{id}/x"]) {
			expect((await ana_.ask({ join: room })).problem).toMatchObject({
				title: "RoomForbidden",
				status: 403,
			});
		}
		expect((await ana_.ask({ join: "x".repeat(513) })).problem.status).toBe(
			400,
		);
		expect((await ana_.ask({ subscribe: "a", state: {} })).problem.status).toBe(
			400,
		);
	});

	test("the authorize of the session is asked too, after the access (#672)", async () => {
		const app = office();
		const id = await app.doc("ana");
		const asked: unknown[] = [];
		const client = app.connect(ana, {
			authorize: (topic, _values, principal) => {
				asked.push([topic, principal?.subject]);
				return topic !== "lobby";
			},
		});
		expect((await client.ask({ join: "lobby" })).problem.status).toBe(403);
		expect((await client.ask({ count: "lobby" })).problem.status).toBe(403);
		const room = `docs/${id}`;
		expect(
			await client.ask({ join: room, state: { cursor: 1 } }),
		).toMatchObject({ joined: room });
		expect(asked.at(-1)).toEqual([room, "ana"]);
	});

	test("who loses access leaves, and the others are told (#672)", async () => {
		const app = office({ settings: { checkSeconds: 1 } });
		const id = await app.doc("ana");
		const room = `docs/${id}`;
		const client = app.connect(ana);
		await client.ask({ join: room, state: { cursor: 1 } });
		await app.give(id, "bia");
		const next = app.connect(person("bia"));
		const { members } = await next.ask({ join: room, state: { cursor: 2 } });
		const gone = members.find(
			({ member }: { member: { name: string } }) => member.name === "ana",
		).id;
		await until(() => client.pushes(room).some(({ end }) => end));
		expect(client.pushes(room).at(-1)).toEqual({ room, end: "forbidden" });
		await until(() => next.pushes(room).some(({ left }) => left));
		expect(next.pushes(room).at(-1)).toEqual({ room, left: [gone], count: 1 });
		client.sent.length = 0;
		await next.ask({ update: room, state: { cursor: 3 } });
		await quiet();
		expect(client.sent).toEqual([]);
	});

	test("a caller whose credentials end leaves, and access that cannot be asked ends too (#672)", async () => {
		let caller: typeof ana | null = ana;
		let broken = false;
		const app = office({
			settings: { checkSeconds: 1 },
			hooks: { authenticator: () => caller },
		});
		const room = `docs/${await app.doc("ana")}`;
		const client = app.connect(undefined);
		const other = app.connect(ana, {
			authorize: () => {
				if (broken) throw new Error("the store is down");
				return true;
			},
		});
		for (const one of [client, other]) {
			expect(await one.ask({ join: room, state: { cursor: 1 } })).toMatchObject(
				{ joined: room, you: expect.any(String) },
			);
		}
		caller = null;
		broken = true;
		await until(() => client.pushes(room).some(({ end }) => end));
		expect(client.pushes(room).at(-1).end).toBe("forbidden");
		// One failure is not lost access; five in a row are.
		expect(await app.rooms.count(room)).toBe(1);
		await until(() => other.pushes(room).some(({ end }) => end), 9000);
		expect(other.pushes(room).at(-1).end).toBe("failed");
		expect(await app.rooms.count(room)).toBe(0);
	}, 15_000);

	test("rooms of the same name in two tenants are two rooms (#672)", async () => {
		const app = office();
		await app.doc("ana", "north", "plan");
		await app.doc("bia", "south", "plan");
		const north = app.connect(ana);
		const south = app.connect(person("bia", "south"));
		await north.ask({ join: "shop/plan" });
		expect(await south.ask({ join: "shop/plan" })).toMatchObject({
			count: 1,
			members: [{ member: { name: "bia" } }],
		});
		await quiet();
		expect(north.pushes("shop/plan")).toEqual([]);
		expect(await app.rooms.count("shop/plan", { tenant: "north" })).toBe(1);
		expect(await app.rooms.presence("shop/plan", { tenant: "south" })).toEqual({
			count: 1,
			members: [{ id: expect.any(String), member: { name: "bia" } }],
		});
		expect(app.rooms.presence("shop/plan")).rejects.toThrow("tenant");
		expect(app.rooms.presence("lobby", { tenant: "north" })).rejects.toThrow(
			"tenant",
		);
	});

	test("the messages between processes cannot be followed as a topic (#672)", async () => {
		const app = office();
		const client = app.connect(ana);
		await client.ask({ join: "lobby" });
		const open = outputOf({
			name: "Open",
			commands: [app.Desk],
			pipe: [websocket({ subscriptions: { topics: ["*", "*/*", "*/*/*"] } })],
		}).build();
		const sent: { problem?: { status: number } }[] = [];
		const session = open.session(
			{ send: (text) => sent.push(JSON.parse(text)) },
			{ hub: app.hub },
		);
		const topic = `\0rooms/${JSON.stringify([null, "lobby"])}`;
		expect(app.hub.size(topic)).toBe(1);
		await session.message(JSON.stringify({ subscribe: topic }));
		expect(sent[0]?.problem?.status).toBe(403);
	});
});

describe("presence", () => {
	test("the room tells who joined, what changed and who left (#672)", async () => {
		const app = office();
		const room = `docs/${await app.doc("ana")}`;
		const one = app.connect(ana);
		const two = app.connect(ana);
		await one.ask({ join: room, state: { cursor: 1 } });
		const { you } = await two.ask({ join: room, state: { cursor: 2 } });
		await until(() => one.pushes(room).length === 1);
		expect(one.pushes(room)[0]).toEqual({
			room,
			joined: [{ id: you, member: { name: "ana" }, state: { cursor: 2 } }],
			count: 2,
		});
		expect(
			await two.ask({ update: room, state: { cursor: 3, typing: true } }),
		).toMatchObject({ updated: room });
		await until(() => one.pushes(room).length === 2);
		expect(one.pushes(room)[1]).toEqual({
			room,
			changed: [{ id: you, state: { cursor: 3, typing: true } }],
			count: 2,
		});
		expect(await two.ask({ leave: room })).toMatchObject({ left: room });
		await until(() => one.pushes(room).length === 3);
		expect(one.pushes(room)[2]).toEqual({ room, left: [you], count: 1 });
		two.sent.length = 0;
		one.session.close();
		await quiet();
		expect(two.sent).toEqual([]);
		expect(await app.rooms.count(room)).toBe(0);
	});

	test("a member is what the view gives, never the principal (#672)", async () => {
		const app = office({
			doc: { member: undefined },
		});
		const room = `docs/${await app.doc("ana")}`;
		const client = app.connect(ana);
		const joined = await client.ask({ join: room, state: { cursor: 1 } });
		expect(joined.members).toEqual([{ id: joined.you, state: { cursor: 1 } }]);
		expect(JSON.stringify(joined)).not.toContain("ana");
		// A view that gives more than it declares is an error of the server.
		const loose = office({
			doc: {
				member: {
					view: blueprintOf((ctx) => ({ name: ctx.string })),
					of: ({ principal }) => ({ name: "Ana", ...principal }),
				},
			},
		});
		const reply = await loose
			.connect(ana)
			.ask({ join: `docs/${await loose.doc("ana")}`, state: { cursor: 1 } });
		expect(reply.problem).toMatchObject({
			status: 500,
			detail: "Internal error.",
		});
		expect(JSON.stringify(reply)).not.toContain("example.com");
	});

	test("a state that fails its blueprint is refused and not pushed (#672)", async () => {
		const app = office();
		const room = `docs/${await app.doc("ana")}`;
		const one = app.connect(ana);
		const two = app.connect(ana);
		await one.ask({ join: room, state: { cursor: 1 } });
		for (const state of [
			{ cursor: "far" },
			{ cursor: 1, other: true },
			undefined,
			"text",
		]) {
			expect((await two.ask({ join: room, state })).problem).toMatchObject({
				title: "InvalidRoomState",
				status: 400,
			});
		}
		await two.ask({ join: room, state: { cursor: 2 } });
		await until(() => one.pushes(room).length === 1);
		const refused = await two.ask({ update: room, state: { cursor: "far" } });
		expect(refused.problem.issues).toMatchObject([{ path: ["cursor"] }]);
		await quiet();
		expect(one.pushes(room)).toHaveLength(1);
		expect(
			(await app.connect(ana).ask({ join: "lobby", state: {} })).problem,
		).toMatchObject({ title: "InvalidRoomState" });
	});

	test("changes of a moment are one push, with the last state (#672)", async () => {
		const app = office({ doc: { updatesPerSecond: 1000 } });
		const room = `docs/${await app.doc("ana")}`;
		const one = app.connect(ana);
		const two = app.connect(ana);
		await one.ask({ join: room, state: { cursor: 0 } });
		await two.ask({ join: room, state: { cursor: 0 } });
		await quiet();
		one.sent.length = 0;
		for (let cursor = 1; cursor <= 200; cursor++) {
			await two.ask({ update: room, state: { cursor } });
		}
		await quiet();
		expect(one.pushes(room).length).toBeLessThan(20);
		expect(one.pushes(room).at(-1).changed[0].state).toEqual({ cursor: 200 });
	});
});

describe("leaving", () => {
	test("a socket closed without a goodbye is gone within the declared time (#672)", async () => {
		const app = office({ doc: { leaveAfterSeconds: 1 } });
		const room = `docs/${await app.doc("ana")}`;
		const silent = app.connect(ana);
		const alive = app.connect(ana);
		const pinged = app.connect(ana);
		for (const client of [silent, alive, pinged]) {
			await client.ask({ join: room, state: { cursor: 1 } });
		}
		const start = performance.now();
		const timer = setInterval(() => {
			void alive.ask({ stay: room });
			pinged.session.alive();
		}, 200);
		await until(() => alive.pushes(room).some(({ left }) => left));
		expect(performance.now() - start).toBeLessThan(1000);
		expect(silent.pushes(room).at(-1)).toEqual({ room, end: "silent" });
		await Bun.sleep(1200);
		expect(await app.rooms.count(room)).toBe(2);
		clearInterval(timer);
		expect((await silent.ask({ stay: room })).problem.status).toBe(409);
	});

	test("a leave, or a close, cancels a join that still waits (#672)", async () => {
		const app = office();
		const gates: (() => void)[] = [];
		const client = app.connect(ana, {
			authorize: () =>
				new Promise((resolve) => gates.push(() => resolve(true))),
		});
		const joining = client.ask({ join: "lobby" });
		await until(() => gates.length === 1);
		const leaving = client.ask({ leave: "lobby" });
		gates[0]?.();
		await Promise.all([joining, leaving]);
		expect(client.sent.at(-1)).toMatchObject({ left: "lobby" });
		expect(await app.rooms.count("lobby")).toBe(0);
		const again = client.ask({ join: "lobby" });
		await until(() => gates.length === 2);
		client.session.close();
		gates[1]?.();
		await again;
		expect(await app.rooms.count("lobby")).toBe(0);
	});
});

describe("the limits of rooms", () => {
	test("members, rooms and updates past the limit are refused (#672)", async () => {
		const app = office({
			doc: { maxMembers: 2, updatesPerSecond: 3, maxStateBytes: 20 },
			settings: { maxRooms: 1 },
		});
		const room = `docs/${await app.doc("ana")}`;
		const one = app.connect(ana);
		await one.ask({ join: room, state: { cursor: 1 } });
		expect((await one.ask({ join: "lobby" })).problem).toMatchObject({
			title: "RoomLimitReached",
			status: 429,
		});
		// The same room again is no other room, nor another member.
		expect(await one.ask({ join: room, state: { cursor: 2 } })).toMatchObject({
			count: 1,
		});
		await app.connect(ana).ask({ join: room, state: { cursor: 1 } });
		expect(
			(await app.connect(ana).ask({ join: room, state: { cursor: 1 } }))
				.problem,
		).toMatchObject({ title: "RoomLimitReached" });
		expect(
			(
				await app
					.connect(ana)
					.ask({ join: room, state: { cursor: 1, x: "y".repeat(20) } })
			).problem.detail,
		).toContain("20 bytes");
		expect(await one.ask({ update: room, state: { cursor: 3 } })).toMatchObject(
			{
				updated: room,
			},
		);
		const past = await one.ask({ update: room, state: { cursor: 4 } });
		expect(past.problem.status).toBe(429);
		await Bun.sleep(400);
		expect(await one.ask({ update: room, state: { cursor: 5 } })).toMatchObject(
			{
				updated: room,
			},
		);
	});

	test("joins sent at once do not pass the limit together (#672)", async () => {
		const app = office({ doc: { maxMembers: 3 }, settings: { maxRooms: 1 } });
		const room = `docs/${await app.doc("ana")}`;
		await Promise.all(
			Array.from({ length: 10 }, () =>
				app.connect(ana).ask({ join: room, state: { cursor: 1 } }),
			),
		);
		expect(await app.rooms.count(room)).toBe(3);
		const client = app.connect(ana);
		const other = `docs/${await app.doc("ana")}`;
		await Promise.all([
			client.ask({ join: "lobby" }),
			client.ask({ join: other, state: { cursor: 1 } }),
		]);
		expect(client.sent.filter(({ joined }) => joined)).toHaveLength(1);
	});

	test("a declaration that cannot be served is refused (#672)", () => {
		const hub = wsHub();
		const secret = blueprintOf((ctx) => ({ key: ctx.password }));
		const open = { access: { public: true } } as const;
		for (const [rooms, reason] of [
			[{}, "at least one"],
			[{ "a//b": open }, "a//b"],
			[{ "a/{}": open }, "a/{}"],
			[{ "a/{x}/{x}": open }, "a/{x}/{x}"],
			[{ a: {} }, "access"],
			[{ a: { ...open, state: secret } }, "sensitive"],
			[{ a: { ...open, leaveAfterSeconds: 0 } }, "leaveAfterSeconds"],
			[{ a: { ...open, other: 1 } }, "other"],
			[{ "a/{x}": open, "a/{y}": open }, "same rooms"],
		] as const) {
			expect(() => roomsOf({ hub, rooms: rooms as never })).toThrow(reason);
		}
		for (const [doc, reason] of [
			[{ access: "Desk.nope" }, "Desk.nope"],
			[{ access: "Desk.slug" }, "id"],
			[{ tenant: undefined }, "tenant"],
			[{ tenant: "nope" }, "nope"],
		] as const) {
			expect(() => office({ doc: doc as never })).toThrow(reason);
		}
		expect(Cursor).toBeDefined();
	});
});

describe("rooms over several processes", () => {
	const pair = (doc = {}) => {
		const broker = memoryBroker();
		const provider = inMemoryProvider();
		const hubs = [1, 2].map(() =>
			redisHub({ client: broker.client(), checkMs: 50 }),
		);
		const [here, there] = hubs.map((hub) => office({ hub, provider, doc })) as [
			ReturnType<typeof office>,
			ReturnType<typeof office>,
		];
		return {
			broker,
			here,
			there,
			close: () => {
				for (const hub of hubs) hub.close();
			},
		};
	};

	test("each process sees the members of the other (#672)", async () => {
		const { here, there, close } = pair();
		const room = `docs/${await here.doc("ana")}`;
		const one = here.connect(ana);
		const two = there.connect(ana);
		await one.ask({ join: room, state: { cursor: 1 } });
		// Those who were there are in the answer.
		const joined = await two.ask({ join: room, state: { cursor: 2 } });
		expect(joined.count).toBe(2);
		await until(() => one.pushes(room).length === 1);
		expect(one.pushes(room)[0]).toMatchObject({
			joined: [{ id: joined.you, state: { cursor: 2 } }],
			count: 2,
		});
		await two.ask({ update: room, state: { cursor: 9 } });
		await until(() => one.pushes(room).length === 2);
		expect(one.pushes(room)[1].changed).toEqual([
			{ id: joined.you, state: { cursor: 9 } },
		]);
		two.session.close();
		await until(() => one.pushes(room).length === 3);
		expect(one.pushes(room)[2]).toEqual({ room, left: [joined.you], count: 1 });
		// A process with no member of the room reads it too.
		expect((await there.rooms.presence(room)).members).toHaveLength(1);
		expect(await there.rooms.count(room)).toBe(1);
		close();
	});

	test("the members of a process that died leave within the declared time, and come back with it (#672)", async () => {
		const { broker, here, there, close } = pair({ leaveAfterSeconds: 1 });
		const room = `docs/${await here.doc("ana")}`;
		const one = here.connect(ana);
		const two = there.connect(ana);
		const timer = setInterval(() => {
			one.session.alive();
			two.session.alive();
		}, 100);
		await one.ask({ join: room, state: { cursor: 1 } });
		const { you } = await two.ask({ join: room, state: { cursor: 2 } });
		await until(() => one.pushes(room).length === 1);
		await Bun.sleep(1500);
		expect(one.pushes(room)).toHaveLength(1);
		broker.stop();
		const start = performance.now();
		await until(() => one.pushes(room).some(({ left }) => left));
		expect(performance.now() - start).toBeLessThan(1050);
		expect(one.pushes(room).at(-1)).toEqual({ room, left: [you], count: 1 });
		broker.start();
		await until(() => one.pushes(room).at(-1).joined !== undefined);
		expect(one.pushes(room).at(-1)).toMatchObject({
			joined: [{ id: you, state: { cursor: 2 } }],
			count: 2,
		});
		clearInterval(timer);
		close();
	}, 15_000);

	test("what is no message of a room is left out (#672)", async () => {
		const app = office();
		const client = app.connect(ana);
		await client.ask({ join: "lobby" });
		const topic = `\0rooms/${JSON.stringify([null, "lobby"])}`;
		const say = (entity: unknown) =>
			app.hub.publish(topic, {
				name: "room",
				command: "",
				operation: "",
				entity,
			} as never);
		for (const entity of [
			null,
			1,
			{},
			{ from: 1 },
			{ from: "x", set: [null] },
			{ from: "x", set: {} },
			{ from: "x", set: [{ id: "a" }] },
			{ from: "x", beat: [["a"]] },
			{ from: "x", left: [1] },
			{ from: "x".repeat(1000), beat: [] },
		]) {
			say(entity);
		}
		// More members than a room takes are not kept either.
		say({
			from: "many",
			set: Array.from({ length: 500 }, (_, index) => ({
				id: `m${index}`,
				v: 1,
			})),
		});
		await quiet();
		expect(await app.rooms.count("lobby")).toBeLessThanOrEqual(101);
		app.hub.publish(topic, null as never);
		expect(await client.ask({ stay: "lobby" })).toMatchObject({
			stayed: "lobby",
		});
	});
});
