import { describe, expect, test } from "bun:test";
import { sinkOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	publishEvents,
	repositoryOf,
	StdUseCases,
	useCaseOf,
	useCasePluginOf,
} from "../../index";

// #369: the `live` a standard list or get gets from what the commands publish.

const plain = sinkOf({ name: "plain", build: () => ({}) })();
const live = sinkOf<object, { live: boolean }>({
	name: "live",
	build: () => ({}),
})({ live: true });

/** The topics of each use case of an application whose command publishes to `topic`. */
function topicsWith(
	topic: string | undefined,
	stage: typeof plain | typeof live = live,
	only?: string[],
	own = false,
) {
	class Order extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ onCreate: () => Placed },
	) {}
	const Placed: EventDefinition = eventOf("placed", Order);
	class Note extends entityOf(blueprintOf((ctx) => ({ text: ctx.string }))) {}
	const options = { scans: "allow" } as const;
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "findById", "findPage", "aggregate"],
		...options,
	});
	const Notes = repositoryOf({
		entity: Note,
		actions: ["findPage"],
		...options,
	});
	const std = StdUseCases.context;
	const Desk = commandOf({
		name: "Desk",
		useCases: {
			place: std.create(Orders, { name: "Place" }),
			list: std.list(Orders, { name: "ListOrders" }),
			get: std.get(Orders, { name: "GetOrder" }),
			own: std.list(Orders, { name: "ListOwn", live: { topics: ["mine"] } }),
			notes: std.list(Notes, { name: "ListNotes" }),
			report: std.report(Orders, { give: { orders: "count" } }),
			...(own ? { flag: ownReport.make(Orders, {}) } : {}),
		},
		...(topic === undefined
			? {}
			: {
					events: publishEvents({
						publisher: "hub",
						topic,
						...(only ? { events: only } : {}),
					}),
				}),
	});
	const App = applicationOf({
		name: "shop",
		entities: { Order, Note },
		repositories: { Orders, Notes },
		commands: { Desk },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Desk],
				pipe: [stage],
			}),
		},
		publishers: { hub: { publish() {} } },
		provider: inMemoryProvider(),
	});
	return Object.fromEntries(
		Object.values(App.describe().useCases).flatMap(({ name, live }) =>
			live === undefined ? [] : [[name, live]],
		),
	);
}

/** A plugin of an application that takes the name of the standard `report`, and writes. */
const ownReport = useCasePluginOf("report", {
	compile: ({ repository }) => ({
		name: "ReportAPost",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
		dependencies: { repository },
		steps: [
			{ run: "nothing", fn: () => ({}), args: [], as: "written" },
			{ return: {} },
		],
	}),
});

/** An application that writes orders in a use case, which another one of a command runs. */
function nested() {
	class Order extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ onCreate: () => Placed },
	) {}
	const Placed: EventDefinition = eventOf("placed", Order);
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "findPage"],
		scans: "allow",
	});
	const std = StdUseCases.context;
	const Place = std.create(Orders, { name: "Place" });
	const nothing = blueprintOf(() => ({}));
	class Import extends useCaseOf({
		name: "Import",
		blueprint: nothing,
		response: nothing,
		dependencies: { place: Place },
	}) {
		override async execute() {
			return {};
		}
	}
	class ImportAll extends useCaseOf({
		name: "ImportAll",
		blueprint: nothing,
		response: nothing,
		dependencies: { one: Import },
	}) {
		override async execute() {
			return {};
		}
	}
	const Reading = commandOf({
		name: "Reading",
		useCases: { list: std.list(Orders, { name: "ListOrders" }) },
	});
	const Imports = commandOf({
		name: "Imports",
		useCases: { all: ImportAll },
		events: publishEvents({ publisher: "hub", topic: "imports" }),
	});
	const App = applicationOf({
		name: "shop",
		entities: { Order },
		repositories: { Orders },
		useCases: { Place, Import },
		commands: { Reading, Imports },
		outputs: {
			Api: outputOf({ name: "Api", commands: [Reading], pipe: [live] }),
		},
		publishers: { hub: { publish() {} } },
		provider: inMemoryProvider(),
	});
	return Object.fromEntries(
		Object.values(App.describe().useCases).flatMap(({ name, live }) =>
			live === undefined ? [] : [[name, live]],
		),
	);
}

const own = { ListOwn: { topics: ["mine"] } };
const derived = (...topics: string[]) => ({ topics, derived: true });

describe("the topics a standard list or get derives", () => {
	test("are those its entity is published to (#369)", () => {
		expect(topicsWith("orders")).toEqual({
			...own,
			ListOrders: derived("orders"),
			GetOrder: derived("orders"),
		} as never);
		expect(topicsWith("{command}/{operation}/{event}")).toEqual({
			...own,
			ListOrders: derived("Desk/place/placed"),
			GetOrder: derived("Desk/place/placed"),
		} as never);
		// A list cannot follow the topic of each order.
		expect(topicsWith("orders/{id}")).toEqual({
			...own,
			GetOrder: derived("orders/{input.id}"),
		} as never);
	});

	test("a report is no write of its entity, and derives none (#663)", () => {
		// `topicsWith` has a `report` in its command: no topic of it is here.
		expect(topicsWith("{command}/{operation}/{event}")).not.toHaveProperty(
			"ReportOrder",
		);
		expect(
			JSON.stringify(topicsWith("{command}/{operation}/{event}")),
		).not.toContain("Desk/report/");
	});

	test("a plugin of the application named report is a write (#663)", () => {
		expect(
			topicsWith("{command}/{operation}/{event}", undefined, undefined, true)
				.ListOrders,
		).toEqual(derived("Desk/place/placed", "Desk/flag/placed") as never);
	});

	test("have those of a command that writes through another use case (#369)", () => {
		expect(nested()).toEqual({ ListOrders: derived("imports") } as never);
	});

	test("are none in an application that did not ask, or that does not publish them (#369)", () => {
		expect(topicsWith("orders", plain)).toEqual(own as never);
		expect(topicsWith(undefined)).toEqual(own as never);
		expect(topicsWith("orders", live, ["other"])).toEqual(own as never);
	});
});
