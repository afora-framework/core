import { applicationOf } from "../core/application/application";
import { currentTime } from "../core/clock";
import { CurrentDelivery } from "../core/delivery/current";
import { InvalidDeliveryRequest } from "../core/delivery/engine-exceptions";
import { type JobEnqueueOptions, jobOf } from "../core/delivery/job";
import type {
	QueueBackend,
	QueueMessage,
} from "../core/delivery/types/queue.interface";
import { timerWait } from "../core/delivery/worker";
import { Exception } from "../core/exception/exception";
import { clock } from "../core/logger/logger";
import { messages } from "../core/output/messages";
import { outputOf } from "../core/output/output";
import { inMemoryProvider } from "../core/repository/in-memory";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { useCaseOf } from "../core/use-case/use-case";
import { blueprintOf } from "../std/blueprint";
import { commandOf } from "../std/command";
import { Delivery, deliveriesOf } from "../std/delivery";
import type { ContractRunner } from "./provider-contract";

/** What {@link queueContract} takes. */
export interface QueueContractOptions {
	/**
	 * Makes the backend, over an empty queue: called once per case. The queue
	 * holds a message for a second or two, and has dead messages. Without it
	 * the jobs wait in the database.
	 */
	readonly backend?: () => QueueBackend | Promise<QueueBackend>;
	/** What stores the deliveries, fresh for each case; `inMemoryProvider()` by default. */
	readonly provider?: () => IRepositoryProvider | Promise<IRepositoryProvider>;
}

interface Run {
	readonly to: string;
	readonly id: string;
	readonly attempt: number;
}

const never = new AbortController().signal;

/**
 * An application whose job `mail` calls `handle`, over a queue that is either
 * the database's or a backend's: nothing else of it differs.
 */
function mailApplication(
	provider: IRepositoryProvider,
	backend: QueueBackend | undefined,
	handle: (run: Run) => unknown,
) {
	const Deliveries = deliveriesOf();
	class Mail extends useCaseOf({
		name: "Mail",
		blueprint: blueprintOf((ctx) => ({ to: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			await handle({
				to: this.input.to,
				id: delivery?.id ?? "",
				attempt: delivery?.attempt ?? 0,
			});
			return {};
		}
	}
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: blueprintOf((ctx) => ({ to: ctx.string, fails: ctx.boolean })),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		dependencies: { mail: jobOf("mail", Mail) },
	}) {
		async execute({ mail } = this.dependencies) {
			const { id } = await mail.enqueue({ to: this.input.to });
			if (this.input.fails) throw new Error("rolled back");
			return { id };
		}
	}
	const app = applicationOf({
		name: "contract",
		provider,
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { Mail },
		commands: {
			Mails: commandOf({
				name: "Mails",
				useCases: { ask: Ask },
				transaction: true,
			}),
		},
		delivery: { repository: Deliveries },
		queues: { mails: backend === undefined ? {} : { backend } },
		jobs: {
			mail: {
				run: Mail,
				queue: "mails",
				// The attempts are the engine's here, and the queue's there.
				...(backend === undefined
					? { backoff: { first: { seconds: 1 } } }
					: {}),
			},
		},
	});
	return {
		app,
		enqueue: (to: string, options?: JobEnqueueOptions) =>
			app.jobs.mail.enqueue({ to }, options),
		ask: async (to: string, fails = false): Promise<string> => {
			const { id } = await app.commands.Mails.run("ask", { to, fails });
			return id;
		},
		/** Sends what is stored and runs what is queued, until `ended` or 20 seconds. */
		work: async (ended: () => boolean): Promise<void> => {
			const until = clock() + 20_000;
			while (!ended() && clock() < until) {
				await app.deliveries.drain();
				await app.queues.drain();
				if (!ended()) await timerWait(50, never);
			}
		},
	};
}

/** An application that reads the messages another system puts in the queue of `backend`. */
function readerApplication(
	backend: QueueBackend,
	handle: (run: Run) => unknown,
) {
	class Receive extends useCaseOf({
		name: "Receive",
		blueprint: blueprintOf((ctx) => ({ to: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			await handle({
				to: this.input.to,
				id: delivery?.id ?? "",
				attempt: delivery?.attempt ?? 0,
			});
			return {};
		}
	}
	const Mails = commandOf({ name: "Mails", useCases: { receive: Receive } });
	return applicationOf({
		name: "reader",
		provider: inMemoryProvider(),
		useCases: { Receive },
		commands: { Mails },
		queues: { incoming: { backend } },
		outputs: {
			Incoming: outputOf({
				name: "Incoming",
				commands: [Mails],
				pipe: [
					messages({
						queue: "incoming",
						operation: "Mails.receive",
						input: { to: "$message.customer.name" },
					}),
				],
			}),
		},
	});
}

/** Why `promise` was refused, when it was with `InvalidDeliveryRequest`. */
async function refusalOf(promise: Promise<unknown>): Promise<boolean> {
	try {
		await promise;
		return false;
	} catch (error) {
		return error instanceof Exception && error.is(InvalidDeliveryRequest);
	}
}

/**
 * Registers the behavior the jobs of an application have over any queue: the
 * same job, enqueued the same way, over the database or over a `backend`.
 * Pass the `describe`, `it` and `expect` of your runner. The cases run in real
 * time, a few seconds each at most.
 */
export function queueContract(
	{ describe, it, expect }: ContractRunner,
	options: QueueContractOptions = {},
): void {
	const fixture = async (handle: (run: Run) => unknown = () => {}) => {
		const backend = await options.backend?.();
		const provider = (await options.provider?.()) ?? inMemoryProvider();
		const ran: Run[] = [];
		const recorded = (run: Run) => {
			ran.push(run);
			return handle(run);
		};
		return {
			...mailApplication(provider, backend, recorded),
			/** Another process, over the same database and the same queue. */
			another: () => mailApplication(provider, backend, recorded),
			ran,
			backend: backend as QueueBackend,
		};
	};
	/** Drains once more: what should not run again does not. */
	const settled = async ({ app }: ReturnType<typeof mailApplication>) => {
		await app.deliveries.drain();
		await app.queues.drain();
	};

	describe("queue contract: jobs", () => {
		it("runs a job once, with its input and its id", async () => {
			const one = await fixture();
			const { id } = await one.enqueue("ana");
			await one.work(() => one.ran.length > 0);
			await settled(one);
			expect(one.ran).toEqual([{ to: "ana", id, attempt: 1 }]);
		});

		it("keeps any text of the input as it is", async () => {
			const one = await fixture();
			const text = 'é "<&>" \\ 𝄞 \u0001 \uffff\n\t日本';
			await one.enqueue(text);
			await one.work(() => one.ran.length > 0);
			expect(one.ran.map(({ to }) => to)).toEqual([text]);
		});

		it("runs a job that failed again, with the same id", async () => {
			const one = await fixture(({ attempt }) => {
				if (attempt === 1) throw new Error("not yet");
			});
			const { id } = await one.enqueue("ana");
			await one.work(() => one.ran.length > 1);
			await settled(one);
			expect(one.ran).toEqual([
				{ to: "ana", id, attempt: 1 },
				{ to: "ana", id, attempt: 2 },
			]);
		});

		it("runs a job of a call that commits, with the id the call was given", async () => {
			const one = await fixture();
			const id = await one.ask("ana");
			await one.work(() => one.ran.length > 0);
			await settled(one);
			expect(one.ran).toEqual([{ to: "ana", id, attempt: 1 }]);
		});

		it("runs no job of a call that rolls back", async () => {
			const one = await fixture();
			let failed = false;
			await one.ask("ana", true).catch(() => {
				failed = true;
			});
			expect(failed).toBe(true);
			await one.ask("bia");
			await one.work(() => one.ran.length > 0);
			await settled(one);
			expect(one.ran.map(({ to }) => to)).toEqual(["bia"]);
		});

		it("runs the job of a process that stopped after its commit, in another one", async () => {
			const one = await fixture();
			const id = await one.ask("ana");
			// The first never works its deliveries.
			const other = one.another();
			await other.work(() => one.ran.length > 0);
			expect(one.ran).toEqual([{ to: "ana", id, attempt: 1 }]);
		});

		it("runs each of many jobs, among two processes", async () => {
			const one = await fixture();
			const other = one.another();
			const names = Array.from({ length: 23 }, (_, index) => `${index}`);
			for (const name of names) await one.enqueue(name);
			const all = () => new Set(one.ran.map(({ to }) => to)).size === 23;
			await Promise.all([one.work(all), other.work(all)]);
			expect([...new Set(one.ran.map(({ to }) => to))].sort()).toEqual(
				names.sort(),
			);
		});

		it("holds a job back for its delay", async () => {
			const one = await fixture();
			// The clock a delay is counted by: it goes on while the machine sleeps.
			const from = currentTime();
			await one.enqueue("ana", { delay: { seconds: 3 } });
			await settled(one);
			expect(one.ran).toEqual([]);
			await one.work(() => one.ran.length > 0);
			expect(one.ran.length).toBe(1);
			// A queue may count in whole seconds, from the one before.
			expect(currentTime() - from > 2900).toBe(true);
		});
	});

	if (options.backend === undefined) return;

	describe("queue contract: messages of another system", () => {
		const reader = async (handle: (run: Run) => unknown = () => {}) => {
			const backend = (await options.backend?.()) as QueueBackend;
			const ran: Run[] = [];
			const app = readerApplication(backend, (run) => {
				ran.push(run);
				return handle(run);
			});
			const send = (body: unknown) =>
				backend.send({ id: "theirs", body: JSON.stringify(body) });
			/** Drains until `ended` or 20 seconds, and once more; gives how many were rejected. */
			const work = async (ended: (rejected: number) => boolean) => {
				const until = clock() + 20_000;
				let rejected = 0;
				while (!ended(rejected) && clock() < until) {
					rejected += (await app.queues.drain()).rejected;
					if (!ended(rejected)) await timerWait(50, never);
				}
				return rejected + (await app.queues.drain()).rejected;
			};
			return { ran, send, work };
		};

		it("runs each one, with its fields and the id the queue gave it", async () => {
			const { ran, send, work } = await reader();
			await send({ customer: { name: "ana" }, more: 1 });
			await send({ customer: { name: "bia" } });
			await work(() => ran.length > 1);
			expect(ran.map(({ to }) => to).sort()).toEqual(["ana", "bia"]);
			const ids = ran.map(({ id }) => id);
			expect(new Set(ids).size).toBe(2);
			expect(ids.includes("")).toBe(false);
		});

		it("gives again only the one that failed, with the same id", async () => {
			const { ran, send, work } = await reader(({ to, attempt }) => {
				if (to === "bia" && attempt === 1) throw new Error("not yet");
			});
			for (const name of ["ana", "bia", "caio"]) {
				await send({ customer: { name } });
			}
			await work(() => ran.length > 3);
			expect(ran.map(({ to }) => to).sort()).toEqual([
				"ana",
				"bia",
				"bia",
				"caio",
			]);
			const again = ran.filter(({ to }) => to === "bia");
			expect(again.map(({ attempt }) => attempt)).toEqual([1, 2]);
			expect(new Set(again.map(({ id }) => id)).size).toBe(1);
		});

		it("does not retry one that is not valid, nor lets it hold the others", async () => {
			const { ran, send, work } = await reader();
			await send({ customer: { name: 7 } });
			await send("text");
			await send({ customer: { name: "ana" } });
			const rejected = await work((count) => count > 1 && ran.length > 0);
			expect(rejected).toBe(2);
			expect(ran.map(({ to }) => to)).toEqual(["ana"]);
		});
	});

	describe("queue contract: backend", () => {
		const receive = async (
			backend: QueueBackend,
			max = 1,
		): Promise<readonly QueueMessage[]> =>
			backend.receive({ max, wait: 2000, signal: never });

		it("refuses what its capabilities leave out, and stores and sends nothing", async () => {
			const one = await fixture();
			const { maxBytes, maxDelay, uniqueKeys } = one.backend.capabilities;
			expect(await refusalOf(one.enqueue("x".repeat(maxBytes)))).toBe(true);
			expect(
				await refusalOf(
					one.enqueue("late", {
						at: new Date(currentTime() + maxDelay + 60_000),
					}),
				),
			).toBe(true);
			if (uniqueKeys) {
				const first = await one.enqueue("same", { key: "k" });
				const again = await one.enqueue("same", { key: "k" });
				expect(again).toEqual({ id: first.id, stored: false });
			} else {
				expect(await refusalOf(one.enqueue("keyed", { key: "k" }))).toBe(true);
			}
			await one.work(() => one.ran.length >= (uniqueKeys ? 1 : 0));
			await settled(one);
			expect(one.ran.length).toBe(uniqueKeys ? 1 : 0);
		});

		it("holds a job that takes longer than the queue holds a message", async () => {
			let heldFor = 0;
			const one = await fixture(() => timerWait(heldFor * 2.5, never));
			await one.backend.send({ id: "probe", body: "probe" });
			const [probe] = await receive(one.backend);
			heldFor = probe?.heldFor ?? 0;
			expect(heldFor > 0).toBe(true);
			await one.backend.done(probe as QueueMessage);
			await one.enqueue("ana");
			let ended = false;
			const other = one.another();
			await Promise.all([
				one
					.work(() => one.ran.length > 0)
					.then(() => {
						ended = true;
					}),
				other.work(() => ended),
			]);
			await settled(one);
			expect(one.ran.length).toBe(1);
		});

		it("runs no message that is not a job, and does not give it again", async () => {
			const one = await fixture();
			const bodies = [
				"not json",
				"null",
				'{"to":"ana"}',
				JSON.stringify({ afora: 1, id: "a", job: "mail", input: { to: 1 } }),
			];
			for (const [index, body] of bodies.entries()) {
				await one.backend.send({ id: `m${index}`, body });
			}
			let rejected = 0;
			const until = clock() + 20_000;
			while (rejected < bodies.length && clock() < until) {
				rejected += (await one.app.queues.drain()).rejected;
			}
			expect(rejected).toBe(bodies.length);
			expect(one.ran).toEqual([]);
			expect(
				(await one.backend.receive({ max: 1, wait: 0, signal: never })).length,
			).toBe(0);
		});

		it("gives back at once a message that is released", async () => {
			const { backend } = await fixture();
			await backend.send({ id: "a", body: "first" });
			const [first] = await receive(backend);
			expect(first?.attempt).toBe(1);
			await backend.release(first as QueueMessage);
			const [again] = await receive(backend);
			expect(again?.body).toBe("first");
			await backend.done(again as QueueMessage);
			expect(
				(await backend.receive({ max: 1, wait: 0, signal: never })).length,
			).toBe(0);
		});

		it("gives no more messages than asked", async () => {
			const { backend } = await fixture();
			for (const id of ["a", "b", "c"]) await backend.send({ id, body: id });
			const two = await receive(backend, 2);
			expect(two.length > 0 && two.length <= 2).toBe(true);
		});

		it("ends a receive that is aborted", async () => {
			const { backend } = await fixture();
			const stop = new AbortController();
			const from = clock();
			setTimeout(() => stop.abort(), 100);
			await backend
				.receive({ max: 1, wait: 10_000, signal: stop.signal })
				.catch(() => []);
			expect(clock() - from < 5000).toBe(true);
		});
	});
}
