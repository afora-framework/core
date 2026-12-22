import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
	type useCaseOf,
} from "../../..";
import { Delivery, deliveriesOf } from "../../../std/delivery";
import { manualClock } from "../../../testing/index";
import { RUNNERS } from "./steps.fixtures";

const Missing = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Missing",
	message: "missing",
});
class Mark extends entityOf(
	blueprintOf((ctx) => ({
		order: ctx.string,
		delivery: ctx.string,
		attempt: ctx.integer,
	})),
) {}

function shopOf(declare: typeof useCaseOf) {
	const Marks = repositoryOf({ entity: Mark, actions: ["create", "findMany"] });
	const Deliveries = deliveriesOf();
	const SendReceipt = declare({
		name: "SendReceipt",
		blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { marks: Marks },
		steps: [
			{
				create: "marks",
				value: {
					order: "$input.orderId",
					delivery: "$delivery.id",
					attempt: "$delivery.attempt",
				},
			},
			{ return: {} },
		],
	});
	const Place = declare({
		name: "Place",
		blueprint: blueprintOf((ctx) => ({
			orderId: ctx.optionalOf(ctx.string),
			paid: ctx.boolean,
		})),
		response: blueprintOf((ctx) => ({ id: ctx.string, stored: ctx.boolean })),
		errors: [Missing],
		steps: [
			{
				enqueue: "sendReceipt",
				input: { orderId: "$input.orderId" },
				delay: { minutes: 5 },
				key: "$input.orderId",
				as: "job",
			},
			{ ensure: "true", value: "$input.paid", error: Missing },
			{ return: { id: "$job.id", stored: "$job.stored" } },
		],
	});
	const clock = manualClock();
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		runtime: { clock },
		entities: { Mark, Delivery },
		repositories: { Marks, Deliveries },
		exceptions: { Missing },
		commands: {
			Shop: commandOf({
				name: "Shop",
				useCases: { place: Place, receipt: SendReceipt },
				transaction: true,
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReceipt: { run: "Shop.receipt" } },
	});
	return { App, clock, Place };
}
const waiting = { where: { queue: "default", status: "pending" } } as const;

describe.each(RUNNERS)("the enqueue step, on %s", (_, { useCaseOf }) => {
	const shop = () => shopOf(useCaseOf);

	test("stores the job in the transaction, with its delay and key (#486)", async () => {
		const { App, clock } = shop();
		const { Deliveries, Marks } = App.repositories;
		await expect(
			App.commands.Shop.run("place", { orderId: "a", paid: false }),
		).rejects.toThrow("missing");
		expect(await Deliveries.count(waiting)).toBe(0);
		const place = () =>
			App.commands.Shop.run("place", { orderId: "a", paid: true });
		const first = await place();
		expect(first.stored).toBe(true);
		expect(await place()).toEqual({ id: first.id, stored: false });
		expect((await App.deliveries.drain()).done).toBe(0);
		clock.advance(300_000);
		expect((await App.deliveries.drain()).done).toBe(1);
		// `$delivery` is the delivery the steps of the job run for.
		const [mark] = await Marks.findMany();
		expect(mark).toMatchObject({ order: "a", delivery: first.id, attempt: 1 });
	});

	test("a job that the list of a try stored is undone before its catch runs, in a transaction (#607)", async () => {
		for (const transaction of [true, false]) {
			const { App: Shop } = shop();
			const { Deliveries, Marks } = Shop.repositories;
			const step = (orderId: string) => ({
				enqueue: "sendReceipt",
				input: { orderId },
				key: orderId,
			});
			class Several extends useCaseOf({
				name: "Several",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				errors: [Missing],
				steps: [
					step("before"),
					{
						try: [
							step("failed"),
							{ ensure: "true", value: false, error: Missing },
						],
						catch: [{ on: ["Missing"], steps: [step("handled")] }],
					},
					{ return: {} },
				],
			}) {}
			const App = applicationOf({
				name: "several",
				provider: inMemoryProvider(),
				entities: { Mark, Delivery },
				repositories: { Marks, Deliveries },
				exceptions: { Missing },
				commands: {
					Shop: commandOf({
						name: "Shop",
						useCases: { several: Several, ...Shop.commands.Shop.useCases },
						transaction,
					}),
				},
				delivery: { repository: Deliveries },
				jobs: { sendReceipt: { run: "Shop.receipt" } },
			});
			await App.commands.Shop.run("several", {});
			const keys = (await App.repositories.Deliveries.findMany(waiting)).map(
				({ key }) => String(key).split(":")[1],
			);
			expect(keys.sort()).toEqual(
				transaction ? ["before", "handled"] : ["before", "failed", "handled"],
			);
		}
	});

	test("an input the job refuses, and a key that is not there, fail the call (#486)", async () => {
		const { App } = shop();
		await expect(
			App.commands.Shop.run("place", { paid: true }),
		).rejects.toMatchObject({ name: "InvalidUseCaseStep" });
		expect(await App.repositories.Deliveries.count(waiting)).toBe(0);
	});

	test("is described as it was declared (#486)", () => {
		const { App } = shop();
		expect(App.describe().useCases.Place?.implementation).toMatchObject({
			kind: "steps",
			steps: [
				{
					enqueue: "sendReceipt",
					input: { orderId: "$input.orderId" },
					delay: { minutes: 5 },
					key: "$input.orderId",
					as: "job",
				},
				{},
				{},
			],
		});
	});

	test("an application without the job refuses the use case (#486)", () => {
		const { Place } = shop();
		expect(() =>
			applicationOf({
				name: "none",
				useCases: { Place },
				exceptions: { Missing },
			}),
		).toThrow(/step 0 of use case "Place" holds the job "sendReceipt"/);
	});

	test("refuses what is not a step (#486)", () => {
		const declare = (...steps: object[]) =>
			useCaseOf({
				name: "Wrong",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				steps: [...steps, { return: {} }] as never,
			});
		const step = { enqueue: "sendReceipt", input: {} };
		for (const wrong of [
			{ ...step, enqueue: "" },
			{ enqueue: "sendReceipt" },
			{ ...step, delay: { weeks: 1 } },
			{ ...step, delay: { days: 1 }, at: "2027-01-01T00:00:00Z" },
			{ ...step, key: "$nothing" },
			{ ...step, key: "$delivery" },
			{ ...step, key: "$delivery.queue" },
		]) {
			expect(() => declare(wrong)).toThrow();
		}
		declare({ ...step, key: "$delivery.id" });
	});

	test("ensuring a value of $delivery makes it usable where it is required (#486)", async () => {
		const Once = useCaseOf({
			name: "Once",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ attempt: ctx.integer })),
			errors: [Missing],
			strictSteps: true,
			steps: [
				{ ensure: "exists", value: "$delivery.attempt", error: Missing },
				{ return: { attempt: "$delivery.attempt" } },
			],
		});
		await expect(Once.run({})).rejects.toThrow("missing");
		useCaseOf({
			name: "Unsure",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ attempt: ctx.integer })),
			strictSteps: true,
			steps: [
				// @ts-expect-error: it is undefined when no delivery runs it.
				{ return: { attempt: "$delivery.attempt" } },
			],
		});
	});

	test("a step may still bind the name `delivery` (#486)", async () => {
		const Ship = useCaseOf({
			name: "Ship",
			blueprint: blueprintOf((ctx) => ({ to: ctx.string })),
			response: blueprintOf((ctx) => ({ to: ctx.string })),
			steps: [
				{
					run: "find",
					fn: (to: string) => ({ to }),
					args: ["$input.to"],
					as: "delivery",
				},
				{ return: { to: "$delivery.to" } },
			],
		});
		expect(await Ship.run({ to: "here" })).toEqual({ to: "here" });
	});
});
