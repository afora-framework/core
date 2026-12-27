import { describe, expect, test } from "bun:test";
import {
	CurrentDelivery,
	type MemoryQueue,
	memoryQueue,
	outboxEvents,
	queueBackendOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	memoryLogProvider,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { testApplicationOf } from "../../testing/index";
import { memoryTracer } from "../tracing/tracing";

const Nothing = blueprintOf(() => ({}));
class Idle extends useCaseOf({
	name: "Idle",
	blueprint: Nothing,
	response: Nothing,
}) {
	async execute() {
		return {};
	}
}

/** An application whose job `mail` waits in the queue `mails`, on `backend`. */
function office(
	backend: MemoryQueue,
	{
		job = {},
		queue = {},
		settings = {},
		handler = async (_to: string) => {},
	}: {
		job?: object;
		queue?: object;
		settings?: object;
		handler?: (to: string) => Promise<unknown>;
	} = {},
) {
	const ran: { to: string; id?: string; attempt?: number }[] = [];
	class Mail extends useCaseOf({
		name: "Mail",
		blueprint: blueprintOf((ctx) => ({ to: ctx.string })),
		response: Nothing,
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			ran.push({ to: this.input.to, ...delivery });
			await handler(this.input.to);
			return {};
		}
	}
	const Deliveries = deliveriesOf();
	const log = memoryLogProvider();
	const App = applicationOf({
		name: "office",
		provider: inMemoryProvider(),
		log: { level: "debug", providers: [log] },
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { Mail },
		delivery: { repository: Deliveries },
		queues: { mails: { backend, ...queue } },
		jobs: { mail: { run: Mail, queue: "mails", ...job } },
		...settings,
	} as never) as never as {
		readonly jobs: {
			mail: {
				enqueue(
					input: object,
					options?: object,
				): Promise<{ id: string; stored: boolean }>;
			};
		};
		readonly repositories: {
			Deliveries: { findMany(q: object): Promise<unknown[]> };
		};
	} & ReturnType<typeof applicationOf>;
	return { App, ran, log, Mail, Deliveries };
}

/** A promise settled from outside. */
function gate() {
	let open!: () => void;
	const passed = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, passed };
}

describe("the queues of an application", () => {
	test("outside of a transaction a job is sent at once, and not stored (#488)", async () => {
		const backend = memoryQueue();
		const { App, ran } = office(backend);
		const { id, stored } = await App.jobs.mail.enqueue({ to: "ana" });
		expect(stored).toBe(true);
		expect(backend.waiting.map((one) => one.id)).toEqual([id]);
		expect(
			await App.repositories.Deliveries.findMany({
				where: { queue: "mails", status: "pending" },
			}),
		).toEqual([]);
		expect(await App.queues.drain()).toEqual({
			done: 1,
			failed: 0,
			rejected: 0,
		});
		expect(ran).toEqual([{ to: "ana", id, attempt: 1 }]);
	});

	test.each(["maxAttempts", "lease", "backoff"])(
		"%s on a job of a queue with a backend is refused at declaration (#488)",
		(key) => {
			const value = {
				maxAttempts: 3,
				lease: { minutes: 1 },
				backoff: { first: { seconds: 1 } },
			}[key];
			expect(() => office(memoryQueue(), { job: { [key]: value } })).toThrow(
				`jobs.mail.${key} is not used`,
			);
		},
	);

	test("an application that gives the queue of an inherited job a backend is held to the same (#488)", () => {
		const { App } = office(memoryQueue(), {
			job: { maxAttempts: 3 },
			queue: { backend: undefined },
		});
		expect(() =>
			applicationOf({
				name: "branch",
				extends: [App as never],
				queues: { mails: { backend: memoryQueue() } },
			}),
		).toThrow("jobs.mail.maxAttempts is not used");
	});

	test("a step whose delay or key the backend cannot honor is refused at declaration (#488)", () => {
		const declare = (step: object, options: object) => {
			const { Mail } = office(memoryQueue());
			const Ask = useCaseOf({
				name: "Ask",
				blueprint: Nothing,
				response: Nothing,
				steps: [
					{ enqueue: "mail", input: { to: "ana" }, ...step },
					{ return: {} },
				],
			} as never);
			return () =>
				office(memoryQueue(options), {
					settings: {
						useCases: { Mail, Ask },
						jobs: { mail: { run: Mail, queue: "mails" } },
					},
				});
		};
		const short = { maxDelay: 60_000 };
		expect(declare({ key: "k" }, {})).toThrow("takes no key");
		expect(declare({ delay: { minutes: 2 } }, short)).toThrow(
			"can wait 60 seconds at most",
		);
		expect(declare({ delay: { minutes: 1 } }, short)).not.toThrow();
		expect(declare({ key: "k" }, { uniqueKeys: true })).not.toThrow();
	});

	test("an event waits in no queue with a backend (#488)", () => {
		expect(() =>
			office(memoryQueue(), {
				settings: {
					commands: {
						Mails: commandOf({
							name: "Mails",
							useCases: { nothing: Idle },
							transaction: true,
							events: outboxEvents({
								publisher: "broker",
								topic: "t",
								queue: "mails",
							}),
						}),
					},
					publishers: { broker: { publish: async () => {} } },
				},
			}),
		).toThrow("a queue with a backend holds jobs only");
		expect(() =>
			office(memoryQueue(), {
				settings: {
					queues: { mails: {}, events: { backend: memoryQueue() } },
				},
			}),
		).toThrow("a queue with a backend holds jobs only");
	});

	test("a backend is one of queueBackendOf, and delivery.queues tunes none (#488)", () => {
		expect(() => office({ send() {} } as never)).toThrow("queueBackendOf");
		const Deliveries = deliveriesOf();
		expect(() =>
			office(memoryQueue(), {
				settings: {
					repositories: { Deliveries },
					delivery: {
						repository: Deliveries,
						queues: { mails: {} },
					},
				},
			}),
		).toThrow("take it out of there");
	});

	test("describe() gives the backend by name, options and capabilities (#488)", () => {
		const backend = queueBackendOf({
			...memoryQueue(),
			name: "pigeon",
			options: { loft: "north" },
			opaque: false,
		});
		const { App } = office(backend as never, { queue: { concurrency: 2 } });
		const { queues } = App.describe();
		expect(JSON.parse(JSON.stringify(queues))).toEqual({
			mails: {
				from: "office",
				concurrency: 2,
				backend: {
					use: "pigeon",
					options: { loft: "north" },
					capabilities: { ...backend.capabilities },
				},
			},
		});
	});

	test("a message for a job of another queue does not run it, and goes back (#488)", async () => {
		const backend = memoryQueue();
		const { App, ran, log, Mail } = office(backend, {
			settings: { queues: { mails: { backend }, other: {} } },
		});
		void Mail;
		const body = (job: string) =>
			JSON.stringify({ afora: 1, id: "a", job, input: { to: "ana" } });
		await backend.send({ id: "a", body: body("secretName") });
		expect(await App.queues.drain()).toEqual({
			done: 0,
			failed: 1,
			rejected: 0,
		});
		expect(ran).toEqual([]);
		expect(backend.waiting.length).toBe(1);
		// What an unread message says of itself is not logged.
		expect(JSON.stringify(log.entries)).not.toContain("secretName");
		expect(JSON.stringify(log.entries)).toContain("queue-unknown-target");
	});

	test("a message that no attempt can run is dead at once, and its body is not logged (#488)", async () => {
		const backend = memoryQueue();
		const { App, log } = office(backend);
		await backend.send({ id: "a", body: "card of Ana" });
		expect((await App.queues.drain()).rejected).toBe(1);
		expect(backend.dead.map(({ id }) => id)).toEqual(["a"]);
		expect(JSON.stringify(log.entries)).not.toContain("card of Ana");
	});

	test("no text the sender chose is in the log or in a span (#488)", async () => {
		const backend = memoryQueue({ heldFor: 5 });
		const trace = memoryTracer();
		const { App, log } = office(backend, { settings: { trace } });
		const send = (message: object) =>
			backend.send({
				id: "x",
				body: JSON.stringify({ afora: 1, id: "a", job: "mail", ...message }),
			});
		await send({ input: { to: "ana", "hush 4111 \n FORGED": 1 } });
		await send({ input: { to: ["hush"] } });
		await send({ input: { to: "ana" }, id: "hush-4111", trace: "hush-4111" });
		await App.queues.drain();
		const written = JSON.stringify([
			log.entries,
			trace.spans.map(({ parent: _, ...span }) => span),
		]);
		expect(written).not.toContain("hush");
		expect(written).not.toContain("FORGED");
		expect(written).toContain("* (undeclared_key)");
		expect(written).toContain("to (invalid_value)");
		expect(written).toContain("queue-done");
	});

	test("the id of a job is logged, as it was made here (#488)", async () => {
		const { App, log } = office(memoryQueue());
		const { id } = await App.jobs.mail.enqueue({ to: "ana" });
		await App.queues.drain();
		const done = log.entries.find((one) => one.event === "queue-done");
		expect(done).toMatchObject({ fields: { id, target: "mail" } });
	});

	test("an extend that fails, or does not answer, is tried again before the hold ends (#488)", async () => {
		for (const broken of ["fails", "hangs"]) {
			const memory = memoryQueue({ heldFor: 400 });
			let extended = 0;
			const backend = queueBackendOf({
				...memory,
				extend: async (message) => {
					if (++extended > 1) return memory.extend(message);
					if (broken === "fails") throw new Error("no answer");
					await new Promise(() => {});
				},
			});
			const { App, ran, log } = office(backend as never, {
				handler: () => Bun.sleep(1000),
			});
			await App.jobs.mail.enqueue({ to: "ana" });
			await App.queues.drain();
			expect(ran.length).toBe(1);
			expect(memory.waiting).toEqual([]);
			expect(JSON.stringify(log.entries)).toContain("queue-extend-failed");
		}
	});

	test("a message that comes again while it runs here is not run twice, and is removed once (#488)", async () => {
		const memory = memoryQueue({ heldFor: 30 });
		const backend = queueBackendOf({
			...memory,
			extend: async () => {
				throw new Error("down");
			},
		});
		const { App, ran, log } = office(backend as never, {
			handler: () => Bun.sleep(150),
		});
		await App.jobs.mail.enqueue({ to: "ana" });
		const first = App.queues.drain();
		await Bun.sleep(60);
		// Its hold ended, so the queue gives it again.
		expect(await App.queues.drain()).toEqual({
			done: 0,
			failed: 0,
			rejected: 0,
		});
		expect(await first).toEqual({ done: 1, failed: 0, rejected: 0 });
		expect(ran.length).toBe(1);
		expect(JSON.stringify(log.entries)).toContain("queue-received-again");
		expect(memory.waiting).toEqual([]);
	});

	test("a job that is held for long is told once (#488)", async () => {
		const { App, log } = office(memoryQueue({ heldFor: 20 }), {
			handler: () => Bun.sleep(400),
		});
		await App.jobs.mail.enqueue({ to: "ana" });
		await App.queues.drain();
		const told = log.entries.filter((one) => one.event === "queue-overdue");
		expect(told.length).toBe(1);
		expect(told[0]).toMatchObject({
			level: "warn",
			fields: { target: "mail" },
		});
	});

	test("two queues are never the same one outside (#488)", () => {
		const backend = memoryQueue();
		expect(() =>
			office(backend, {
				settings: { queues: { mails: { backend }, other: { backend } } },
			}),
		).toThrow('"mails" and "other"');
		const at = (address: string) =>
			queueBackendOf({ ...memoryQueue(), address });
		const two = (one: string, other: string) =>
			office(backend, {
				settings: {
					queues: {
						mails: { backend: at(one) },
						other: { backend: at(other) },
					},
				},
			});
		expect(() => two("a", "a")).toThrow('"mails" and "other"');
		expect(() => two("a", "b")).not.toThrow();
	});

	test("stop() waits for what runs and gives back what was not started (#488)", async () => {
		const backend = memoryQueue();
		const { open, passed } = gate();
		const begun = gate();
		const { App, ran } = office(backend, {
			queue: { concurrency: 1 },
			handler: async () => {
				begun.open();
				await passed;
			},
		});
		await App.jobs.mail.enqueue({ to: "ana" });
		await App.jobs.mail.enqueue({ to: "bia" });
		await App.start();
		App.queues.start();
		await begun.passed;
		const stopped = App.stop();
		open();
		await stopped;
		expect(ran.map(({ to }) => to)).toEqual(["ana"]);
		expect(backend.waiting.length).toBe(1);
	});

	test("a message received while it stops is given back, not run (#488)", async () => {
		const memory = memoryQueue();
		const asked = gate();
		const arrive = gate();
		const backend = queueBackendOf({
			...memory,
			receive: async (options) => {
				asked.open();
				await arrive.passed;
				return memory.receive({ ...options, signal: AbortSignal.any([]) });
			},
		});
		const { App, ran } = office(backend as never);
		await App.jobs.mail.enqueue({ to: "ana" });
		await App.start();
		App.queues.start();
		await asked.passed;
		const stopped = App.stop();
		arrive.open();
		await stopped;
		expect(ran).toEqual([]);
		// Not held any more: another process gets it now.
		const signal = new AbortController().signal;
		const [again] = await memory.receive({ max: 1, wait: 0, signal });
		expect(again?.attempt).toBe(2);
	});

	test("deliver() runs the messages of a platform and gives those that failed (#488)", async () => {
		const memory = memoryQueue();
		const backend = queueBackendOf({
			...memory,
			name: "platform",
			messagesOf: (event) =>
				(event as { bodies?: string[] }).bodies?.map((body, index) => ({
					id: `m${index}`,
					body,
					attempt: 1,
					receipt: "",
					heldFor: 0,
				})),
		});
		const { App, ran } = office(backend as never, {
			handler: async (to) => {
				if (to === "bia") throw new Error("no");
			},
		});
		const bodies = ["ana", "bia", "caio"].map((to) =>
			JSON.stringify({ afora: 1, id: to, job: "mail", input: { to } }),
		);
		expect(await App.queues.deliver({ bodies })).toEqual({ failed: ["m1"] });
		expect(ran.length).toBe(3);
		expect(await App.queues.deliver({ bodies }, { until: () => true })).toEqual(
			{ failed: ["m0", "m1", "m2"] },
		);
		await expect(App.queues.deliver({})).rejects.toThrow("not of a queue");
	});

	test("a test application sends nothing to the backend (#488)", async () => {
		const backend = memoryQueue();
		const { App, ran } = office(backend);
		const app = await testApplicationOf(App as never);
		await (app as never as typeof App).jobs.mail.enqueue({ to: "ana" });
		expect(backend.waiting).toEqual([]);
		expect((await (app as never as typeof App).queues.drain()).done).toBe(1);
		expect(ran.length).toBe(1);
		await (app as never as typeof App).stop();
	});

	test("the relay says where it sent a job, and a schedule is stored first (#488)", async () => {
		const backend = memoryQueue();
		const { App, log } = office(backend, {
			settings: {
				schedules: {
					often: { job: "mail", input: { to: "all" }, every: { minutes: 1 } },
				},
			},
		});
		const { schedules } = App as never as {
			schedules: { often: { run(): Promise<unknown> } };
		};
		await App.deliveries.drain();
		await App.deliveries.drain();
		expect(backend.waiting.length).toBe(1);
		expect(JSON.stringify(log.entries)).toContain('"sentTo":"memory"');
		await schedules.often.run();
		expect(backend.waiting.length).toBe(2);
	});
});
