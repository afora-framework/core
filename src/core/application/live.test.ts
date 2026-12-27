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
		actions: ["create", "findById", "findPage"],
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

	test("are none in an application that did not ask, or that does not publish them (#369)", () => {
		expect(topicsWith("orders", plain)).toEqual(own as never);
		expect(topicsWith(undefined)).toEqual(own as never);
		expect(topicsWith("orders", live, ["other"])).toEqual(own as never);
	});
});
