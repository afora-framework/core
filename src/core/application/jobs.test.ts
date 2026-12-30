import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import { CurrentDelivery, jobOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	memoryLogProvider,
	providersOf,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { manualClock, testApplicationOf } from "../../testing/index";

const Receipt = blueprintOf((ctx) => ({ orderId: ctx.string }));
const Nothing = blueprintOf(() => ({}));
const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "refused",
});
const WAITING = { where: { queue: "default", status: "pending" } } as const;
class Order extends entityOf(blueprintOf((ctx) => ({ item: ctx.string }))) {}

/** A promise settled from outside. */
function gate() {
	let open!: () => void;
	const passed = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, passed };
}

/** A shop whose `place` enqueues a receipt, `ran` each time with what it was given. */
function shop(
	settings: object = {},
	{
		job = {},
		handler = async (_attempt: number) => {},
		transaction = true,
		ordersProvider = undefined as IRepositoryProvider | undefined,
	} = {},
) {
	const clock = manualClock();
	const ran: { orderId: string; id?: string; attempt?: number }[] = [];
	class SendReceipt extends useCaseOf({
		name: "SendReceipt",
		blueprint: Receipt,
		response: Nothing,
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			ran.push({ orderId: this.input.orderId, ...delivery });
			await handler(delivery?.attempt ?? 0);
			return {};
		}
	}
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "count"],
		...(ordersProvider === undefined ? {} : { provider: ordersProvider }),
	});
	class Place extends useCaseOf({
		name: "Place",
		blueprint: blueprintOf((ctx) => ({
			item: ctx.string,
			fails: ctx.optionalOf(ctx.boolean),
			key: ctx.optionalOf(ctx.string),
		})),
		response: blueprintOf((ctx) => ({ job: ctx.string, stored: ctx.boolean })),
		dependencies: {
			orders: Orders,
			receipts: jobOf("sendReceipt", SendReceipt),
		},
		errors: [Refused],
	}) {
		async execute({ orders, receipts } = this.dependencies) {
			const { item, fails, key } = this.input;
			await orders.create({ item });
			const { id, stored } = await receipts.enqueue({ orderId: item }, { key });
			if (fails) throw new Refused({ source: "Place" });
			return { job: id, stored };
		}
	}
	const Deliveries = deliveriesOf();
	const log = memoryLogProvider();
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		runtime: { clock },
		log: { level: "debug", providers: [log] },
		entities: { Order, Delivery },
		repositories: { Orders, Deliveries },
		useCases: { SendReceipt },
		exceptions: { Refused },
		commands: {
			Shop: commandOf({
				name: "Shop",
				useCases: { place: Place },
				transaction,
			}),
		},
		delivery: { repository: Deliveries },
		queues: { emails: { concurrency: 2 } },
		jobs: { sendReceipt: { run: SendReceipt, ...job } },
		...settings,
	});
	return { App, ran, clock, log, SendReceipt, Deliveries };
}

describe("enqueuing a job", () => {
	test("checks the input by the use case and fails with its issues (#486)", async () => {
		const { App } = shop();
		const failed = App.jobs.sendReceipt.enqueue({ orderId: 1 } as never);
		await expect(failed).rejects.toMatchObject({
			name: "InvalidUseCaseInput",
			details: { issues: [{ path: ["orderId"] }] },
		});
		expect(await App.repositories.Deliveries.count(WAITING)).toBe(0);
	});

	test("runs the use case later, with the id and the attempt (#486)", async () => {
		const { App, ran } = shop();
		const { id, stored } = await App.jobs.sendReceipt.enqueue({ orderId: "a" });
		expect(stored).toBe(true);
		expect(ran).toEqual([]);
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		expect(ran).toEqual([{ orderId: "a", id, attempt: 1 }]);
	});

	test("a call that commits leaves one job, one that rolls back none (#486)", async () => {
		const { App } = shop();
		const { Deliveries, Orders } = App.repositories;
		await expect(
			App.commands.Shop.run("place", { item: "a", fails: true }),
		).rejects.toThrow("refused");
		expect(await Deliveries.count(WAITING)).toBe(0);
		expect(await Orders.count()).toBe(0);
		await App.commands.Shop.run("place", { item: "a" });
		expect(await Deliveries.count(WAITING)).toBe(1);
	});

	test("without a transaction the job is stored on its own (#486)", async () => {
		const { App } = shop({}, { transaction: false });
		await expect(
			App.commands.Shop.run("place", { item: "a", fails: true }),
		).rejects.toThrow("refused");
		expect(await App.repositories.Deliveries.count(WAITING)).toBe(1);
	});

	test("a command with a transaction needs its deliveries on the same provider (#486)", () => {
		expect(() => shop({}, { ordersProvider: inMemoryProvider() })).toThrow(
			/share one provider/,
		);
	});

	test("a delay and a date wait by the clock of the application (#486)", async () => {
		const { App, ran, clock } = shop();
		const now = clock();
		const { enqueue } = App.jobs.sendReceipt;
		await enqueue({ orderId: "late" }, { delay: { minutes: 5 } });
		await enqueue({ orderId: "dated" }, { at: new Date(now + 60_000) });
		await enqueue({ orderId: "past" }, { at: "2001-01-01T00:00:00Z" });
		const orders = () => ran.map(({ orderId }) => orderId);
		await App.deliveries.drain();
		expect(orders()).toEqual(["past"]);
		clock.advance(60_000);
		await App.deliveries.drain();
		expect(orders()).toEqual(["past", "dated"]);
		clock.advance(240_000);
		await App.deliveries.drain();
		expect(orders()).toEqual(["past", "dated", "late"]);
	});

	test("refuses options it cannot keep (#486)", async () => {
		const { App } = shop();
		for (const options of [
			{ delay: { minutes: 1 }, at: new Date() },
			{ delay: { weeks: 1 } },
			{ delay: { days: 1e9 } },
			{ at: "2027-01-01T09:00:00" },
			{ at: "2027-02-30T00:00:00Z" },
			{ at: "2027-02-29T00:00:00+02:00" },
			{ at: new Date(Number.NaN) },
			{ key: "" },
			{ priority: 1 },
		]) {
			await expect(
				App.jobs.sendReceipt.enqueue({ orderId: "a" }, options as never),
			).rejects.toMatchObject({ name: "InvalidDeliveryRequest" });
		}
	});

	test("a key stores the job once, in a transaction too (#486)", async () => {
		const { App } = shop();
		const first = await App.commands.Shop.run("place", {
			item: "a",
			key: "one",
		});
		const again = await App.commands.Shop.run("place", {
			item: "b",
			key: "one",
		});
		expect(again).toEqual({ job: first.job, stored: false });
		// The call of the repeated key keeps what else it wrote.
		expect(await App.repositories.Orders.count()).toBe(2);
		const [row] = await App.repositories.Deliveries.findMany({
			where: { queue: "default", status: "pending" },
		});
		expect(row?.key).toBe("sendReceipt:one");
	});

	test("outside an application there is nowhere to store it (#486)", async () => {
		const { SendReceipt } = shop();
		class Asks extends useCaseOf({
			name: "Asks",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { receipts: jobOf("sendReceipt", SendReceipt) },
		}) {
			async execute({ receipts } = this.dependencies) {
				await receipts.enqueue({ orderId: "a" });
				return {};
			}
		}
		await expect(Asks.run({})).rejects.toThrow(/stored by an application/);
		const asked: unknown[] = [];
		await new Asks({}).execute({
			receipts: {
				enqueue: async (input) => {
					asked.push(input);
					return { id: "1", stored: true };
				},
			},
		});
		expect(asked).toEqual([{ orderId: "a" }]);
	});
});

describe("running a job", () => {
	test("fails twice, then succeeds: three attempts by its backoff (#486)", async () => {
		const { App, ran, clock } = shop(
			{},
			{
				job: {
					maxAttempts: 5,
					backoff: { first: { seconds: 2 }, factor: 3 },
				},
				handler: async (attempt) => {
					if (attempt < 3) throw new Error("the mail server is down");
				},
			},
		);
		const { id } = await App.jobs.sendReceipt.enqueue({ orderId: "a" });
		expect((await App.deliveries.drain()).failed).toBe(1);
		clock.advance(1999);
		expect((await App.deliveries.drain()).failed).toBe(0);
		clock.advance(1);
		expect((await App.deliveries.drain()).failed).toBe(1);
		clock.advance(6000);
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(ran.map(({ attempt }) => attempt)).toEqual([1, 2, 3]);
		expect(new Set(ran.map((run) => run.id))).toEqual(new Set([id]));
		const row = await App.repositories.Deliveries.findById(id);
		expect(row).toMatchObject({ status: "done", attempts: 3 });
	});

	test("one that always fails is dead, logged and kept, and holds its key until discarded (#486)", async () => {
		let down = true;
		const { App, ran, clock, log } = shop(
			{},
			{
				job: { maxAttempts: 2, backoff: { first: { seconds: 1 } } },
				handler: async () => {
					if (down) throw new Error("the mail server is down");
				},
			},
		);
		const { enqueue } = App.jobs.sendReceipt;
		const ask = () => enqueue({ orderId: "a" }, { key: "a" });
		const { id } = await ask();
		await App.deliveries.drain();
		clock.advance(1000);
		expect((await App.deliveries.drain()).dead).toBe(1);
		expect(log.entries.map(({ event }) => event)).toContain("delivery-dead");
		expect(
			(await App.repositories.Deliveries.findById(id))?.lastError,
		).toContain("the mail server is down");
		expect(await ask()).toEqual({ id, stored: false });

		down = false;
		await App.deliveries.retry(id);
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(ran).toHaveLength(3);

		down = true;
		const other = await enqueue({ orderId: "b" }, { key: "b" });
		await App.deliveries.drain();
		clock.advance(1000);
		await App.deliveries.drain();
		await App.deliveries.discard(other.id);
		await App.deliveries.drain();
		expect((await enqueue({ orderId: "b" }, { key: "b" })).stored).toBe(true);
	});

	test("an input that no longer fits is rejected at the first attempt (#486)", async () => {
		const { App, ran } = shop();
		const { id } = await App.repositories.Deliveries.create({
			kind: "job",
			queue: "default",
			target: "sendReceipt",
			status: "pending",
			dueAt: new Date(0).toISOString(),
			attempts: 0,
			payload: { order: "a" },
		});
		expect((await App.deliveries.drain()).dead).toBe(1);
		expect(ran).toEqual([]);
		const row = await App.repositories.Deliveries.findById(id);
		expect(row?.lastError).toStartWith("DeliveryRejected");
	});

	test("the lease comes from the declaration (#486)", async () => {
		const held = gate();
		const started = gate();
		const { App, clock } = shop(
			{},
			{
				job: { lease: { seconds: 30 } },
				handler: async () => {
					started.open();
					await held.passed;
				},
			},
		);
		const { id } = await App.jobs.sendReceipt.enqueue({ orderId: "a" });
		const pass = App.deliveries.drain();
		await started.passed;
		const row = await App.repositories.Deliveries.findById(id);
		expect(Date.parse(row?.dueAt ?? "")).toBe(clock() + 30_000);
		held.open();
		await pass;
	});

	test("a full queue does not delay another, and none passes its concurrency (#486)", async () => {
		const held = gate();
		const full = gate();
		let running = 0;
		let most = 0;
		const ran: string[] = [];
		class Slow extends useCaseOf({
			name: "Slow",
			blueprint: Nothing,
			response: Nothing,
		}) {
			async execute() {
				most = Math.max(most, ++running);
				if (running === 2) full.open();
				await held.passed;
				running--;
				return {};
			}
		}
		const quick = gate();
		class Quick extends useCaseOf({
			name: "Quick",
			blueprint: Nothing,
			response: Nothing,
		}) {
			async execute() {
				ran.push("quick");
				quick.open();
				return {};
			}
		}
		const Deliveries = deliveriesOf();
		const App = applicationOf({
			name: "queues",
			provider: inMemoryProvider(),
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Slow, Quick },
			delivery: { repository: Deliveries },
			queues: { reports: { concurrency: 2 } },
			jobs: { slow: { run: Slow, queue: "reports" }, quick: { run: Quick } },
		});
		for (let count = 0; count < 5; count++) await App.jobs.slow.enqueue();
		await App.jobs.quick.enqueue();
		const pass = App.deliveries.drain();
		await Promise.all([full.passed, quick.passed]);
		expect(ran).toEqual(["quick"]);
		held.open();
		expect((await pass).done).toBe(6);
		expect(most).toBe(2);
	});

	test("an operation runs with its transaction, its events and the declared context (#486)", async () => {
		const seen: unknown[] = [];
		const Who = blueprintOf((ctx) => ({ region: ctx.string }));
		class Close extends useCaseOf({
			name: "Close",
			blueprint: blueprintOf((ctx) => ({ month: ctx.integer })),
			response: Nothing,
			context: Who,
			dependencies: { delivery: CurrentDelivery },
		}) {
			async execute({ delivery } = this.dependencies) {
				seen.push([this.input.month, this.context.region, delivery?.attempt]);
				return {};
			}
		}
		const Deliveries = deliveriesOf();
		const of = (context?: object) =>
			applicationOf({
				name: "billing",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				commands: {
					Billing: commandOf({
						name: "Billing",
						context: Who,
						useCases: { close: Close },
						transaction: true,
					}),
				},
				delivery: { repository: Deliveries },
				jobs: {
					closeMonth: {
						run: "Billing.close",
						...(context === undefined ? {} : { context }),
					} as { run: "Billing.close" },
				},
			});
		expect(() => of()).toThrow(/jobs.closeMonth.context.*region/);
		const App = of({ region: "south" });
		await App.jobs.closeMonth.enqueue({ month: 12 });
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(seen).toEqual([[12, "south", 1]]);
		await expect(
			// @ts-expect-error the input is that of the operation
			App.jobs.closeMonth.enqueue({ month: "x" }),
		).rejects.toThrow();
	});
});

describe("the context of a job taken from its input", () => {
	const Project = blueprintOf((ctx) => ({ projectId: ctx.string }));
	class Task extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
	) {}
	const AddInput = blueprintOf((ctx) => ({
		projectId: ctx.string,
		title: ctx.string,
		note: ctx.optionalOf(ctx.string),
		size: ctx.optionalOf(ctx.integer),
	}));

	/** Tasks kept apart by project, added by a job: of an operation, or of a use case alone. */
	function board(
		context: object | undefined,
		alone = false,
		commandContext: object = Project,
	) {
		const Tasks = repositoryOf({
			entity: Task,
			actions: ["create", "findMany"],
			scope: { key: "projectId", context: "projectId" },
		});
		const Deliveries = deliveriesOf();
		const seen: unknown[] = [];
		class Add extends useCaseOf({
			name: "Add",
			blueprint: AddInput,
			response: Nothing,
			context: Project,
			dependencies: { tasks: Tasks },
		}) {
			async execute({ tasks } = this.dependencies) {
				const { projectId } = this.context;
				await tasks.create({ projectId, title: this.input.title });
				const mine = await tasks.findMany();
				seen.push([projectId, mine.map(({ title }) => title)]);
				return {};
			}
		}
		const App = applicationOf({
			name: "board",
			provider: inMemoryProvider(),
			entities: { Task, Delivery },
			repositories: { Tasks, Deliveries },
			useCases: { Add },
			commands: {
				Board: commandOf({
					name: "Board",
					context: commandContext as typeof Project,
					useCases: { add: Add },
					transaction: true,
				}),
			},
			delivery: { repository: Deliveries },
			jobs: {
				add: {
					run: alone ? Add : "Board.add",
					...(context === undefined ? {} : { context }),
				} as { run: typeof Add },
			},
		});
		return { App, seen };
	}

	test("refuses a use case context the command cannot give, even when the input gives the rest (#486)", () => {
		const Region = blueprintOf((ctx) => ({ region: ctx.string }));
		expect(() => board({ region: "$input.projectId" }, false, Region)).toThrow(
			/projectId/,
		);
	});

	test.each([
		["an operation", false],
		["a use case alone", true],
	])(
		"%s runs in the tenant the input gives, and reaches no other (#486)",
		async (_, alone) => {
			const { App, seen } = board({ projectId: "$input.projectId" }, alone);
			for (const [projectId, title] of [
				["a", "one"],
				["b", "two"],
				["a", "three"],
			] as const) {
				await App.jobs.add.enqueue({ projectId, title });
				expect((await App.deliveries.drain()).done).toBe(1);
			}
			expect(seen).toEqual([
				["a", ["one"]],
				["b", ["two"]],
				["a", ["one", "three"]],
			]);
			expect(App.describe().jobs?.add?.context).toEqual({
				projectId: "$input.projectId",
			});
		},
	);

	test("refuses a reference that does not name a required key of the input (#486)", () => {
		for (const [context, reason] of [
			[{ projectId: "$input.project" }, /"project"/],
			[{ projectId: "$input.note" }, /optional/],
			[{ projectId: "$input" }, /\$input\.<key>/],
			[{ projectId: "$input.projectId.id" }, /\$input\.<key>/],
			[{ projectId: "$context.projectId" }, /\$input\.<key>/],
			[{ projectId: "$5" }, /\$input\.<key>/],
			[{ projectId: "$input.projectId", other: "$input.title" }, /other/],
			[{}, /projectId/],
		] as const) {
			expect(() => board(context)).toThrow(/jobs\.add/);
			expect(() => board(context)).toThrow(reason);
		}
	});

	test("{ literal } is a text that starts with $ (#486)", async () => {
		const { App, seen } = board({ projectId: { literal: "$input.title" } });
		await App.jobs.add.enqueue({ projectId: "a", title: "one" });
		await App.deliveries.drain();
		expect(seen).toEqual([["$input.title", ["one"]]]);
	});

	test("a value the context refuses fails at enqueue, and is dead when it was stored (#486)", async () => {
		const Deliveries = deliveriesOf();
		const Level = useCaseOf({
			name: "Level",
			blueprint: blueprintOf((ctx) => ({ level: ctx.string })),
			response: Nothing,
			context: blueprintOf((ctx) => ({ level: ctx.integer })),
			steps: [{ return: {} }],
		});
		const App = applicationOf({
			name: "levels",
			provider: inMemoryProvider(),
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Level },
			delivery: { repository: Deliveries },
			jobs: { level: { run: Level, context: { level: "$input.level" } } },
		});
		await expect(
			App.jobs.level.enqueue({ level: "high" }),
		).rejects.toMatchObject({ name: "InvalidUseCaseContext" });
		expect(await App.repositories.Deliveries.count(WAITING)).toBe(0);
		await App.repositories.Deliveries.create({
			kind: "job",
			queue: "default",
			target: "level",
			status: "pending",
			dueAt: new Date(0).toISOString(),
			attempts: 0,
			payload: { level: "high" },
		});
		expect((await App.deliveries.drain()).dead).toBe(1);
	});
});

describe("declaring jobs", () => {
	test("refuses a queue that is not declared and a run that is not registered (#486)", () => {
		expect(() => shop({}, { job: { queue: "mail" } })).toThrow(
			/the queue "mail"/,
		);
		for (const run of ["Shop.refund", "Store.place"]) {
			expect(() => shop({ jobs: { sendReceipt: { run } } })).toThrow(
				`the operation "${run}"`,
			);
		}
		class Other extends useCaseOf({
			name: "Other",
			blueprint: Nothing,
			response: Nothing,
		}) {
			async execute() {
				return {};
			}
		}
		expect(() => shop({ jobs: { other: { run: Other } } })).toThrow(
			/use case "Other"/,
		);
	});

	test("refuses a job without `delivery` (#486)", () => {
		expect(() => shop({ delivery: undefined, queues: undefined })).toThrow(
			/`jobs` are stored deliveries/,
		);
		expect(() => shop({ delivery: undefined })).toThrow(/`queues` hold/);
	});

	test("refuses a sensitive input at any depth (#486)", () => {
		const Deliveries = deliveriesOf();
		const of = (blueprint: ReturnType<typeof blueprintOf>) => {
			class Reset extends useCaseOf({
				name: "Reset",
				blueprint: blueprint as typeof Receipt,
				response: Nothing,
			}) {
				async execute() {
					return {};
				}
			}
			return applicationOf({
				name: "users",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Reset },
				delivery: { repository: Deliveries },
				jobs: { reset: { run: Reset } },
			});
		};
		const Inner = blueprintOf((ctx) => ({
			password: ctx.optionalOf(ctx.password),
		}));
		expect(() => of(Inner as never)).toThrow(/sensitive key "password"/);
		expect(() =>
			of(blueprintOf((ctx) => ({ users: ctx.listOf(Inner) })) as never),
		).toThrow(/sensitive key "users.password"/);
	});

	test("refuses settings that are not those of a job (#486)", () => {
		for (const job of [
			{ maxAttempts: 0 },
			{ lease: { minutes: -1 } },
			{ lease: {} },
			{ backoff: { factor: 0.5 } },
			{ backoff: { first: "1s" } },
			{ retries: 3 },
			{ context: { region: "south" } },
		]) {
			expect(() => shop({}, { job })).toThrow(/jobs\.sendReceipt/);
		}
	});

	test("refuses a lease or a backoff longer than 100 years (#486)", () => {
		for (const job of [
			{ lease: { days: 36_501 } },
			{ lease: { days: Number.POSITIVE_INFINITY } },
			{ backoff: { first: { days: 36_501 } } },
			{ backoff: { max: { days: Number.POSITIVE_INFINITY } } },
		]) {
			expect(() => shop({}, { job })).toThrow(/100 years at most/);
		}
		expect(() => shop({}, { job: { lease: { days: 36_500 } } })).not.toThrow();
	});

	test("delivery.queues is refused and says where it goes (#670)", () => {
		const { Deliveries } = shop();
		const declaring = (name: string) =>
			applicationOf({
				name,
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				delivery: {
					repository: Deliveries,
					queues: { mail: { concurrency: 2 } },
				} as never,
			});
		// A parent is refused by its own name, before anything extends it.
		for (const name of ["queues", "base"]) {
			expect(() => declaring(name)).toThrow(
				expect.objectContaining({
					source: name,
					details: {
						reason:
							"delivery.queues was removed: declare the queue in `queues`.",
					},
				}),
			);
		}
	});

	test("queues tunes a queue of the database (#670)", async () => {
		const { Deliveries } = shop();
		const App = applicationOf({
			name: "queues",
			provider: inMemoryProvider(),
			entities: { Delivery },
			repositories: { Deliveries },
			delivery: { repository: Deliveries },
			queues: { mail: { concurrency: 2 } },
		});
		await expect(
			App.deliveries.drain({ queues: ["mail"] }),
		).resolves.toMatchObject({ done: 0 });
		expect(App.describe().queues?.mail).toMatchObject({ concurrency: 2 });
		expect(App.describe().delivery).not.toHaveProperty("queues");
	});

	test("an entity of its own named as one of afora is told to take another name (#670)", () => {
		class Own extends entityOf(
			blueprintOf((ctx) => ({ item: ctx.string })),
			{
				name: "Delivery",
			},
		) {}
		expect(() =>
			applicationOf({
				name: "shop",
				provider: inMemoryProvider(),
				entities: { Delivery: Own, Sent: Delivery },
			}),
		).toThrow(/name an entity of your own otherwise/);
	});

	test("a dependency names a declared job that runs its use case (#486)", () => {
		expect(() => shop({ jobs: {} })).toThrow(
			/the job "sendReceipt", not in its jobs/,
		);
		expect(() =>
			shop({ jobs: { sendReceipt: { run: "Shop.place" } } }),
		).toThrow(/expects the job "sendReceipt" to run "SendReceipt"/);
	});

	test("describe gives the queues and the jobs as declared (#486)", () => {
		const { App } = shop(
			{},
			{ job: { queue: "emails", maxAttempts: 5, lease: { minutes: 2 } } },
		);
		const described = App.describe();
		expect(described.queues).toEqual({
			emails: { from: "shop", concurrency: 2 },
		});
		expect(described.jobs).toEqual({
			sendReceipt: {
				from: "shop",
				run: "SendReceipt",
				queue: "emails",
				maxAttempts: 5,
				lease: { minutes: 2 },
			},
		});
		expect(described.useCases.Place?.dependencies.receipts).toEqual({
			kind: "job",
			ref: "sendReceipt",
		});
	});
});

describe("the jobs of other applications", () => {
	test("an application that extends another runs its jobs, and tunes its queues (#486)", async () => {
		const { App, ran } = shop({}, { job: { queue: "emails" } });
		const Outer = applicationOf({
			name: "outer",
			extends: [App],
			queues: { emails: { concurrency: 1 } },
		});
		await Outer.jobs.sendReceipt.enqueue({ orderId: "a" });
		expect((await Outer.deliveries.drain()).done).toBe(1);
		expect(ran).toHaveLength(1);
		expect(Outer.describe().jobs?.sendReceipt?.from).toBe("shop");
		expect(Outer.describe().queues?.emails).toEqual({
			from: "outer",
			concurrency: 1,
		});
		expect(() =>
			applicationOf({
				name: "twice",
				extends: [App],
				jobs: { sendReceipt: { run: "Shop.place" } },
			}),
		).toThrow(/declared twice/);
	});

	test("an inherited job brings its queue, whatever delivery works it (#486)", async () => {
		const ran: string[] = [];
		class Send extends useCaseOf({
			name: "Send",
			blueprint: Receipt,
			response: Nothing,
		}) {
			async execute() {
				ran.push(this.input.orderId);
				return {};
			}
		}
		const storage = (name: string) => {
			const repository = deliveriesOf();
			return {
				name,
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { [`${name}Deliveries`]: repository },
				delivery: { repository },
			};
		};
		const Base = applicationOf({
			...storage("Base"),
			queues: { emails: { concurrency: 1 } },
			useCases: { Send },
			jobs: { send: { run: Send, queue: "emails" } },
		});
		const Other = applicationOf(storage("Other"));
		const Own = applicationOf({ ...storage("Own"), extends: [Base] });
		const Later = applicationOf({ name: "Later", extends: [Base, Other] });
		const Third = applicationOf({ ...storage("Third"), extends: [Own] });
		for (const App of [Own, Later, Third]) {
			await App.jobs.send.enqueue({ orderId: App.name });
			expect((await App.deliveries.drain()).done).toBe(1);
		}
		expect(ran).toEqual(["Own", "Later", "Third"]);
	});

	test("app.with runs the job over what it replaces (#486)", async () => {
		const { App, ran } = shop();
		const asked: unknown[] = [];
		const Faked = App.with({
			useCases: {
				SendReceipt: async (input) => {
					asked.push(input);
					return {};
				},
			},
		});
		await Faked.jobs.sendReceipt.enqueue({ orderId: "a" });
		await Faked.deliveries.drain();
		expect(asked).toEqual([{ orderId: "a" }]);
		expect(ran).toEqual([]);
	});

	test("testApplicationOf keeps the jobs in a store of its own (#486)", async () => {
		const { App, ran } = shop();
		await using Tested = await testApplicationOf(App);
		await Tested.commands.Shop.run("place", { item: "a" });
		expect(await App.repositories.Deliveries.count(WAITING)).toBe(0);
		expect((await Tested.deliveries.drain()).done).toBe(1);
		expect(ran).toHaveLength(1);
	});
});

test("a storage of named providers serves the jobs (#486)", async () => {
	const Providers = providersOf({ main: inMemoryProvider() });
	const { App, ran } = shop({
		provider: Providers.main,
		providers: Providers,
	});
	await App.commands.Shop.run("place", { item: "a" });
	expect((await App.deliveries.drain()).done).toBe(1);
	expect(ran).toHaveLength(1);
});
