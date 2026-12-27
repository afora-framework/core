import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	listOf,
	optionalOf,
	outputOf,
	recordOf,
	recordPluginOf,
	useCaseOf,
	variantOf,
	viewOf,
} from "@afora/core";
import { formulaOf, sliceOf } from "@afora/core/experimental";
import { hono } from "../../hono/src/index";
import {
	type RoomDeclaration,
	roomsOf,
	sse,
	websocket,
	wsHub,
} from "../src/index";
import { redisHub } from "../src/redis";
import { memoryBroker } from "./broker";
import { office, person } from "./rooms-fixture";

// biome-ignore lint/suspicious/noExplicitAny: blueprints of any shape
type Any = any;

const Sensitive = () =>
	class Person extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, document: ctx.string })),
		{ name: "Person", sensitive: ["document"] },
	) {};
const Encrypted = () =>
	class Person extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, document: ctx.string })),
		{ name: "Person", encrypted: ["document"] } as Any,
	) {};

describe("SEC-129: what an entity says of its keys holds in a room", () => {
	const declare = (part: Partial<RoomDeclaration>) =>
		roomsOf({
			name: "office",
			hub: wsHub(),
			rooms: { lobby: { access: { public: true }, ...part } },
		});
	const shapes: Record<string, (Person: Any) => Any> = {
		"the entity": (Person) => Person,
		"its blueprint": (Person) => Person.blueprint,
		"a blueprint that holds it": (Person) =>
			blueprintOf(() => ({ by: Person.blueprint })),
		"a list": (Person) =>
			blueprintOf(() => ({ all: listOf(Person.blueprint) })),
		"an optional": (Person) =>
			blueprintOf(() => ({ by: optionalOf(Person.blueprint) })),
		"a variant": (Person) =>
			blueprintOf((ctx) => ({
				by: variantOf("kind", {
					person: Person.blueprint,
					bot: blueprintOf(() => ({ tag: ctx.string })),
				}),
			})),
		"a slice": (Person) =>
			sliceOf(Person.blueprint, { document: true } as never),
		"a view": (Person) => viewOf(Person, { paper: "$.document" } as never),
	};
	for (const [kind, make] of [
		["sensitive", Sensitive],
		["encrypted", Encrypted],
	] as const) {
		for (const [shape, of] of Object.entries(shapes)) {
			test(`${shape} with a key the options say is ${kind} is refused`, () => {
				const blueprint = of(make());
				expect(() =>
					declare({ member: { view: blueprint, of: () => ({}) } }),
				).toThrow("sensitive");
				expect(() => declare({ state: blueprint })).toThrow("sensitive");
			});
		}
	}

	test("a sensitive key that a plugin or a formula adds is refused", () => {
		class Held extends recordOf(
			blueprintOf((ctx) => ({ document: ctx.string })),
			{ sensitive: ["document"] },
		) {}
		const held = recordPluginOf("held", Held);
		const fields = blueprintOf((ctx) => ({ name: ctx.string }));
		class ByPlugin extends entityOf(fields, { plugins: [held] } as Any) {}
		class ByFormula extends entityOf(fields, {
			formulas: [
				formulaOf("holding", {
					plugins: [held],
					sensitive: { document: "It keeps it." },
				} as Any),
			],
		} as Any) {}
		for (const { blueprint } of [ByPlugin, ByFormula] as Any[]) {
			expect(Object.keys(blueprint.properties)).toContain("document");
			expect(() =>
				declare({ member: { view: blueprint, of: () => ({}) } }),
			).toThrow('"document"');
			expect(() => declare({ state: blueprint })).toThrow('"document"');
		}
	});

	test("a record declared after the rooms is noticed when the output is built", () => {
		const view = blueprintOf((ctx) => ({ name: ctx.string }));
		const rooms = declare({ member: { view, of: () => ({ name: "Ana" }) } });
		class Late extends recordOf(view, { sensitive: ["name"] }) {}
		expect(Late.name).toBe("Late");
		const { Desk } = office();
		const output = outputOf({
			name: "Late",
			commands: [Desk],
			pipe: [websocket({}, { rooms })],
		});
		expect(() => output.build()).toThrow("sensitive");
	});

	test("a live query whose input a later record says is sensitive is refused", () => {
		const input = blueprintOf((ctx) => ({ pin: ctx.string }));
		class Find extends useCaseOf({
			name: "Find",
			blueprint: input,
			response: blueprintOf((ctx) => ({ n: ctx.integer })),
			route: { method: "get", path: "/find" },
			live: { topics: ["pins"] },
		}) {
			override async execute() {
				return { n: 1 };
			}
		}
		const Pins = commandOf({ name: "Pins", useCases: { find: Find } });
		class Late extends recordOf(input, { sensitive: ["pin"] }) {}
		expect(Late.name).toBe("Late");
		const build = (...pipe: Any[]) =>
			outputOf({ name: "Out", commands: [Pins], pipe: pipe as Any }).build();
		expect(() => build(websocket({ live: true }))).toThrow('"pin"');
		expect(() =>
			build(
				sse({ path: "/events", topics: [], publisher: "hub", live: true }),
				hono(),
			),
		).toThrow('"pin"');
	});
});

describe("SEC-133: rooms of two declarations are never the same rooms", () => {
	const open = { access: { public: true } } as const;
	const Note = blueprintOf((ctx) => ({ note: ctx.string }));

	/** Two outputs of one application, each with its own declaration of `docs/{id}`. */
	const two = (hubs: Any[], names = ["staff", "site"]) => {
		const staff = office({
			hub: hubs[0],
			settings: { name: names[0] },
			doc: { state: Note, maxMembers: 1 },
		});
		const site = office({
			hub: hubs[1],
			settings: { name: names[1] },
			doc: { ...open, tenant: undefined, state: undefined, member: undefined },
		});
		return { staff, site };
	};
	const apart = async ({ staff, site }: ReturnType<typeof two>) => {
		const room = `docs/${await staff.doc("ana")}`;
		const ana = staff.connect(person("ana"));
		const anyone = site.connect(null);
		expect((await staff.connect(null).ask({ join: room })).problem.status).toBe(
			401,
		);
		expect(await anyone.ask({ join: room })).toMatchObject({ count: 1 });
		// Nor do they count in the limit of the other.
		expect(
			await ana.ask({ join: room, state: { note: "internal" } }),
		).toMatchObject({ count: 1, joined: room });
		await ana.ask({ update: room, state: { note: "more" } });
		await Bun.sleep(300);
		expect(anyone.pushes(room)).toEqual([]);
		expect(ana.pushes(room).flatMap(({ joined = [] }) => joined)).toEqual([]);
		const read = await anyone.ask({ presence: room });
		expect(read.count).toBe(1);
		expect(JSON.stringify(read)).not.toContain("internal");
		expect(await site.rooms.count(room)).toBe(1);
		expect(await staff.rooms.count(room)).toBe(1);
	};

	test("over one hub", async () => {
		const hub = wsHub();
		await apart(two([hub, hub]));
	});

	test("over the hubs of two processes, even with one name", async () => {
		for (const names of [
			["staff", "site"],
			["same", "same"],
		]) {
			const broker = memoryBroker();
			const hubs = [1, 2].map(() => redisHub({ client: broker.client() }));
			await apart(two(hubs, names));
			for (const hub of hubs) hub.close();
		}
	});

	test("the same declaration in two processes is one", async () => {
		const broker = memoryBroker();
		const hubs = [1, 2].map(() => redisHub({ client: broker.client() }));
		const [here, there] = hubs.map((hub) => office({ hub })) as [Any, Any];
		await here.connect().ask({ join: "lobby" });
		expect(await there.connect().ask({ join: "lobby" })).toMatchObject({
			count: 2,
		});
		for (const hub of hubs) hub.close();
	});

	test("two of one name over one hub, or none, are refused", () => {
		const hub = wsHub();
		const rooms = { lobby: open };
		// One that is refused takes no name.
		expect(() => roomsOf({ name: "a", hub, rooms: {} })).toThrow("at least");
		roomsOf({ name: "a", hub, rooms });
		expect(() => roomsOf({ name: "a", hub, rooms })).toThrow('"a"');
		roomsOf({ name: "b", hub, rooms });
		roomsOf({ name: "a", hub: wsHub(), rooms });
		for (const name of [undefined, "", 1, "x".repeat(65)]) {
			expect(() =>
				roomsOf({ name: name as never, hub: wsHub(), rooms }),
			).toThrow("name");
		}
	});

	test("one given to two outputs asks the same operation in both", async () => {
		const app = office();
		const other = office();
		const again = (commands: Any[]) =>
			outputOf({
				name: "Again",
				commands: commands as Any,
				pipe: [websocket({}, { rooms: app.rooms })],
			});
		again([app.Desk]).build();
		class Other extends useCaseOf({
			name: "Other",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
		}) {
			override async execute() {
				return { id: this.input.id };
			}
		}
		const Desk = commandOf({
			name: "Desk",
			useCases: { ...other.Desk.useCases, get: Other } as Any,
		});
		expect(() => again([Desk]).build()).toThrow("another operation");
	});
});
