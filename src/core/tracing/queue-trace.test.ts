import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	type ITracer,
	type ITraceSpan,
	inMemoryProvider,
	type MemorySpan,
	memoryTracer,
	repositoryOf,
	resetApplication,
	useCaseOf,
} from "../../index";
import {
	Delivery,
	deliveriesOf,
	TracedDelivery,
	tracedDeliveriesOf,
} from "../../std/delivery";
import { jobOf } from "../delivery/job";
import { recentTracer } from "./recent";

afterEach(() => resetApplication());

const Empty = blueprintOf(() => ({}));
class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.string })),
	{ onCreate: () => OrderPlaced },
) {}
const OrderPlaced: EventDefinition = eventOf("placed", Order, async () => {});
const Orders = repositoryOf({ entity: Order, actions: ["create", "count"] });

class SendReceipt extends useCaseOf({
	name: "SendReceipt",
	blueprint: Empty,
	response: Empty,
}) {
	override async execute() {
		return {};
	}
}
class CountOrders extends useCaseOf({
	name: "CountOrders",
	blueprint: Empty,
	response: Empty,
	dependencies: { orders: Orders },
}) {
	override async execute({ orders = this.dependencies.orders } = {}) {
		await orders.count();
		return {};
	}
}
class PlaceOrder extends useCaseOf({
	name: "PlaceOrder",
	blueprint: Empty,
	response: Empty,
	dependencies: {
		orders: Orders,
		receipts: jobOf("sendReceipt", SendReceipt),
	},
}) {
	override async execute({
		orders = this.dependencies.orders,
		receipts = this.dependencies.receipts,
	} = {}) {
		await orders.create({ item: "tea" });
		await receipts.enqueue({});
		return {};
	}
}
class PlaceBySteps extends useCaseOf({
	name: "PlaceBySteps",
	blueprint: Empty,
	response: Empty,
	steps: [{ enqueue: "sendReceipt", input: {}, as: "receipt" }, { return: {} }],
}) {}

/** A shop whose deliveries keep their trace, or not. */
function shop(tracer: ITracer | undefined, kept: boolean) {
	const Deliveries = kept ? tracedDeliveriesOf() : deliveriesOf();
	return applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		entities: { Order, Delivery: kept ? TracedDelivery : Delivery },
		repositories: {
			Orders,
			Deliveries,
		},
		useCases: { SendReceipt },
		commands: {
			Shop: commandOf({
				name: "Shop",
				useCases: { place: PlaceOrder, steps: PlaceBySteps },
				transaction: true,
			}),
			Desk: commandOf({
				name: "Desk",
				useCases: { count: CountOrders },
				transaction: true,
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReceipt: { run: SendReceipt } },
		subscriptions: {
			countOnPlaced: { on: "Order.placed", run: "Desk.count", input: {} },
		},
		...(tracer === undefined ? {} : { trace: tracer }),
	} as never) as unknown as {
		commands: { Shop: { run(op: string, input: object): Promise<unknown> } };
		deliveries: { drain(): Promise<{ readonly done: number }> };
	};
}

const spanNamed = (spans: readonly MemorySpan[], name: string) =>
	spans.find((span) => span.name === name) as MemorySpan;

class Note extends entityOf(blueprintOf((ctx) => ({ text: ctx.string }))) {
	whisper() {
		this.emit(NoteWhispered);
	}
}
const NoteWhispered: EventDefinition = eventOf(
	"whispered",
	Note,
	async () => {},
);

describe("the trace across a queue", () => {
	test("a delivery links to the span that stored it, and what it runs nests in it (#490)", async () => {
		const tracer = memoryTracer();
		const App = shop(tracer, true);
		await App.commands.Shop.run("place", {});
		expect((await App.deliveries.drain()).done).toBe(2);
		const { spans } = tracer;
		const job = spanNamed(spans, "delivery job sendReceipt");
		expect(job.link).toBe(spanNamed(spans, "use-case PlaceOrder").id);
		expect(job.parent).toBeUndefined();
		expect(spanNamed(spans, "use-case SendReceipt").parent).toBe(job);

		const subscription = spanNamed(
			spans,
			"delivery subscription countOnPlaced",
		);
		expect(subscription.link).toBe(spanNamed(spans, "command Shop.place").id);
		const command = spanNamed(spans, "command Desk.count");
		expect(command.parent).toBe(subscription);
		expect(spanNamed(spans, "use-case CountOrders").parent).toBe(command);
	});

	test("the job of an enqueue step links to the step (#490)", async () => {
		const tracer = memoryTracer();
		const App = shop(tracer, true);
		await App.commands.Shop.run("steps", {});
		await App.deliveries.drain();
		const { spans } = tracer;
		expect(spanNamed(spans, "delivery job sendReceipt").link).toBe(
			spanNamed(spans, "step receipt (enqueue)").id,
		);
	});

	test("an event stored after the call links to its command (#490)", async () => {
		const Notes = repositoryOf({ entity: Note, actions: ["create", "update"] });
		class Write extends useCaseOf({
			name: "Write",
			blueprint: Empty,
			response: Empty,
			dependencies: { notes: Notes },
		}) {
			override async execute({ notes = this.dependencies.notes } = {}) {
				const note = await notes.create({ text: "tea" });
				note.whisper();
				await notes.update(note);
				return {};
			}
		}
		const tracer = memoryTracer();
		const Deliveries = tracedDeliveriesOf();
		const App = applicationOf({
			name: "notes",
			provider: inMemoryProvider(),
			entities: { Note, Delivery: TracedDelivery },
			repositories: { Notes, Deliveries },
			useCases: { SendReceipt },
			commands: {
				Desk: commandOf({ name: "Desk", useCases: { write: Write } }),
				Post: commandOf({ name: "Post", useCases: { send: SendReceipt } }),
			},
			delivery: { repository: Deliveries },
			subscriptions: {
				sendOnWhisper: { on: "Note.whispered", run: "Post.send", input: {} },
			},
			trace: tracer,
		});
		await App.commands.Desk.run("write", {});
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(
			spanNamed(tracer.spans, "delivery subscription sendOnWhisper").link,
		).toBe(spanNamed(tracer.spans, "command Desk.write").id);
	});

	test("a Delivery without the key stores what it did, and has no link (#490)", async () => {
		const tracer = memoryTracer();
		const App = shop(tracer, false);
		await App.commands.Shop.run("place", {});
		expect((await App.deliveries.drain()).done).toBe(2);
		const job = spanNamed(tracer.spans, "delivery job sendReceipt");
		expect(job.link).toBeUndefined();
		expect(spanNamed(tracer.spans, "use-case SendReceipt").parent).toBe(job);
	});

	test("without a trace, or with ids that cannot be stored, a delivery has no link (#490)", async () => {
		expect(await stored(undefined)).toBe(2);
		for (const id of [undefined, "", "two words", "x".repeat(257), 7]) {
			const links: unknown[] = [];
			const tracer: ITracer = {
				startSpan(_name, _attributes, _parent, ...link) {
					links.push(...link);
					return { id, end() {} } as unknown as ITraceSpan;
				},
			};
			expect(await stored(tracer)).toBe(2);
			expect(links).toEqual([]);
		}
		const throwing: ITracer = {
			startSpan: () => ({
				get id(): string {
					throw new Error("no ids today");
				},
				end() {},
			}),
		};
		expect(await stored(throwing)).toBe(2);
	});

	test("the text of a delivery names the request that stored it (#490)", async () => {
		const tracer = recentTracer();
		const App = shop(tracer, true);
		await App.commands.Shop.run("place", {});
		await App.deliveries.drain();
		const job = tracer.requests.find(
			({ name }) => name === "delivery job sendReceipt",
		);
		expect(job?.from).toBe("command Shop.place");
		expect(String(job).split("\n")[0]).toEndWith("  from command Shop.place");
	});
});

/** How many deliveries of an order are run, with `tracer`. */
async function stored(tracer: ITracer | undefined): Promise<number> {
	const App = shop(tracer, true);
	await App.commands.Shop.run("place", {});
	return (await App.deliveries.drain()).done;
}
