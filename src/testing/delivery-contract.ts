import { applicationOf } from "../core/application/application";
import { DEFAULT_ATTEMPTS } from "../core/delivery/backoff";
import { CurrentDelivery } from "../core/delivery/current";
import { deliveryEngineOf } from "../core/delivery/engine";
import { DeliveryRejected } from "../core/delivery/exceptions";
import { jobOf } from "../core/delivery/job";
import type {
	DeliveryDraft,
	DeliveryMessage,
} from "../core/delivery/types/delivery.interface";
import type {
	DeliveryEngineSettings,
	DeliveryRepository,
	DeliveryTarget,
} from "../core/delivery/types/engine.interface";
import { deliveryWriterOf } from "../core/delivery/write";
import type { LogFields, LogLevel } from "../core/logger/logger";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { withRuntime } from "../core/runtime-scope";
import { useCaseOf } from "../core/use-case/use-case";
import { blueprintOf } from "../std/blueprint";
import { commandOf } from "../std/command";
import { Delivery, deliveriesOf } from "../std/delivery";
import { manualClock } from "./clock";
import type { ContractRunner } from "./provider-contract";

/** What {@link deliveryContract} takes besides the provider. */
export interface DeliveryContractOptions {
	/**
	 * Run the cases of a delivery written in the transaction of a call.
	 * Defaults to `provider.capabilities?.transactions`.
	 */
	readonly transactions?: boolean;
	/**
	 * How many deliveries two workers share in the case of the race.
	 *
	 * @default 1000
	 */
	readonly rows?: number;
}

const DAY = 86_400_000;
const RETENTION = 7 * DAY;
const { lease: LEASE, maxAttempts: ATTEMPTS } = DEFAULT_ATTEMPTS;

/** A promise settled from outside: what a handler waits for. */
function gate() {
	let open!: () => void;
	const passed = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, passed };
}

/** Resolves once `count` calls of `hit` were made. */
function counter(count: number) {
	const { open, passed } = gate();
	let hits = 0;
	return {
		hit: () => {
			hits++;
			if (hits === count) open();
		},
		reached: passed,
	};
}

/** A wait that only ends when it is told to. */
const untilAborted = (_ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve) => {
		signal.addEventListener("abort", () => resolve(), { once: true });
	});

/** `repository` with some of its methods replaced. */
const overriding = (
	repository: DeliveryRepository,
	methods: Partial<DeliveryRepository>,
): DeliveryRepository => ({
	findById: (id) => repository.findById(id),
	findByKey: (key) => repository.findByKey(key),
	findMany: (query) => repository.findMany(query),
	create: (input) => repository.create(input),
	update: (row) => repository.update(row),
	delete: (row) => repository.delete(row),
	...methods,
});

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	return undefined;
}

/**
 * An application over `provider` with a job, `mail`, that `handle` runs, and
 * a command that enqueues it, in a transaction when `transaction`.
 */
function mailApplication(
	provider: IRepositoryProvider,
	transaction: boolean,
	handle: (run: { readonly to: string; readonly id?: string }) => void,
) {
	const Deliveries = deliveriesOf();
	const Address = blueprintOf((ctx) => ({ to: ctx.string }));
	const Nothing = blueprintOf(() => ({}));
	class Mail extends useCaseOf({
		name: "Mail",
		blueprint: Address,
		response: Nothing,
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			handle({ to: this.input.to, ...delivery });
			return {};
		}
	}
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: blueprintOf((ctx) => ({
			to: ctx.string,
			fails: ctx.boolean,
		})),
		response: blueprintOf((ctx) => ({ stored: ctx.boolean })),
		dependencies: { mail: jobOf("mail", Mail) },
	}) {
		async execute({ mail } = this.dependencies) {
			const { to, fails } = this.input;
			const { stored } = await mail.enqueue({ to }, { key: to });
			if (fails) throw new Error("rolled back");
			return { stored };
		}
	}
	return applicationOf({
		name: "contract",
		provider,
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { Mail },
		commands: {
			Mails: commandOf({ name: "Mails", useCases: { ask: Ask }, transaction }),
		},
		delivery: { repository: Deliveries },
		queues: { mails: { concurrency: 2 } },
		jobs: {
			mail: {
				run: Mail,
				queue: "mails",
				maxAttempts: 2,
				backoff: { first: { seconds: 1 } },
			},
		},
		schedules: {
			weekly: { job: "mail", input: { to: "all" }, cron: "0 9 * * MON" },
		},
	});
}

/**
 * Registers the behavior the delivery engine must have over a provider: that
 * it claims each delivery once, retries, gives up, cleans and survives a
 * worker that stops halfway. Pass the `describe`, `it` and `expect` of your
 * runner and a factory of fresh, empty providers (called once per case),
 * which store the entity `Delivery`. Time is a `manualClock`: nothing waits.
 */
export function deliveryContract(
	runner: ContractRunner,
	makeProvider: () => IRepositoryProvider | Promise<IRepositoryProvider>,
	options: DeliveryContractOptions = {},
): void {
	const { describe, expect } = runner;

	async function fixture(clock: ReturnType<typeof manualClock>) {
		const provider = await makeProvider();
		const Deliveries = deliveriesOf({ provider });
		const lines: {
			readonly level: LogLevel;
			readonly event: string;
			readonly fields: LogFields;
		}[] = [];
		const write =
			(level: LogLevel) =>
			(event: string, fields: LogFields = {}) => {
				lines.push({ level, event, fields });
			};
		/** An engine whose targets are all handled by `handle`. */
		const engineOf = (
			handle: (message: DeliveryMessage) => Promise<void> | void,
			given: Partial<DeliveryEngineSettings> & {
				readonly target?: Partial<DeliveryTarget>;
			} = {},
		) => {
			const { target, ...settings } = given;
			return deliveryEngineOf({
				source: "contract",
				repository: Deliveries,
				queues: { events: { concurrency: 5 } },
				targetOf: () => ({
					...DEFAULT_ATTEMPTS,
					...target,
					handle: async (message) => handle(message),
				}),
				retention: RETENTION,
				logger: {
					debug: write("debug"),
					info: write("info"),
					warn: write("warn"),
					error: write("error"),
				},
				wait: untilAborted,
				...settings,
			});
		};
		const store = (...drafts: Partial<DeliveryDraft>[]) =>
			deliveryWriterOf(Deliveries).write(
				drafts.map((draft) => ({
					kind: "publish",
					queue: "events",
					target: "realtime",
					payload: { topic: "posts", event: { name: "created" } },
					...draft,
				})),
			);
		/** Stores one delivery, and gives its id. */
		const storeOne = async (draft: Partial<DeliveryDraft> = {}) =>
			((await store(draft))[0] as { readonly id: string }).id;
		const rowOf = async (id: string) => {
			const row = await Deliveries.findById(id);
			if (row === undefined) return undefined;
			const { status, attempts, dueAt, claimedBy, lastError, version } = row;
			return { status, attempts, dueAt, claimedBy, lastError, version };
		};
		const statusOf = async (id: string) => (await rowOf(id))?.status;
		const events = () => lines.map(({ event }) => event);
		const at = (ms = 0) => new Date(clock.now() + ms).toISOString();
		return {
			provider,
			Deliveries,
			engineOf,
			store,
			storeOne,
			rowOf,
			statusOf,
			lines,
			events,
			at,
			clock,
		};
	}

	const it = (
		name: string,
		body: (context: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
	) =>
		runner.it(name, () => {
			const clock = manualClock();
			return withRuntime({ clock }, async () => body(await fixture(clock)));
		});

	describe("delivery contract", () => {
		it("delivers what was stored and marks it done (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			at,
		}) => {
			const id = await storeOne();
			const got: DeliveryMessage[] = [];
			const report = await engineOf((message) => {
				got.push(message);
			}).drain();
			expect(report).toEqual({
				done: 1,
				failed: 0,
				dead: 0,
				lost: 0,
				removed: 0,
				more: false,
			});
			expect(got).toEqual([
				{
					id,
					kind: "publish",
					queue: "events",
					target: "realtime",
					payload: { topic: "posts", event: { name: "created" } },
					attempt: 1,
					maxAttempts: ATTEMPTS,
					createdAt: at(),
				},
			]);
			const row = await rowOf(id);
			expect([row?.status, row?.attempts, row?.dueAt, row?.claimedBy]).toEqual([
				"done",
				1,
				at(RETENTION),
				undefined,
			]);
		});

		it("two workers run each delivery once (#484)", async ({
			engineOf,
			store,
		}) => {
			const total = options.rows ?? 1000;
			const receipts = await store(
				...Array.from({ length: total }, (_, n) => ({ payload: n })),
			);
			const runs = new Map<string, number>();
			const count = ({ id }: DeliveryMessage) => {
				runs.set(id, (runs.get(id) ?? 0) + 1);
			};
			const reports = await Promise.all([
				engineOf(count).drain(),
				engineOf(count).drain(),
			]);
			expect(reports.reduce((sum, { done }) => sum + done, 0)).toBe(total);
			expect(receipts.every(({ id }) => runs.get(id) === 1)).toBe(true);
			expect(runs.size).toBe(total);
		});

		it("leaves a delivery that is not due until it is (#484)", async ({
			engineOf,
			storeOne,
			at,
			clock,
		}) => {
			await storeOne({ dueAt: at(60_000) });
			let runs = 0;
			const engine = engineOf(() => {
				runs++;
			});
			await engine.drain();
			expect(runs).toBe(0);
			clock.advance(59_999);
			await engine.drain();
			expect(runs).toBe(0);
			clock.advance(1);
			await engine.drain();
			expect(runs).toBe(1);
		});

		it("runs what is due from the oldest to the newest (#484)", async ({
			engineOf,
			store,
			at,
		}) => {
			await store(
				{ payload: 3, dueAt: at(-1000) },
				{ payload: 1, dueAt: at(-3000) },
				{ payload: 2, dueAt: at(-2000) },
			);
			const order: unknown[] = [];
			await engineOf(
				({ payload }) => {
					order.push(payload);
				},
				{ queues: { events: { concurrency: 1 } } },
			).drain();
			expect(order).toEqual([1, 2, 3]);
		});

		it("a delivery that fails twice and then succeeds has three attempts (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			at,
			clock,
			events,
		}) => {
			const id = await storeOne();
			const attempts: number[] = [];
			const engine = engineOf(({ attempt }) => {
				attempts.push(attempt);
				if (attempt < 3) throw new Error(`no ${attempt}`);
			});
			expect((await engine.drain()).failed).toBe(1);
			const first = await rowOf(id);
			expect([first?.status, first?.dueAt, first?.lastError]).toEqual([
				"pending",
				at(10_000),
				"Error: no 1",
			]);
			expect(first?.claimedBy).toBe(undefined);
			clock.advance(10_000);
			await engine.drain();
			expect((await rowOf(id))?.dueAt).toBe(at(20_000));
			clock.advance(20_000);
			expect((await engine.drain()).done).toBe(1);
			expect(attempts).toEqual([1, 2, 3]);
			const last = await rowOf(id);
			expect([last?.status, last?.attempts]).toEqual(["done", 3]);
			expect(events()).toEqual([
				"delivery-failed",
				"delivery-failed",
				"delivery-done",
			]);
		});

		it("one that always fails ends dead, logged and still stored (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			clock,
			lines,
		}) => {
			const id = await storeOne();
			let runs = 0;
			const engine = engineOf(() => {
				runs++;
				throw new Error("down");
			});
			for (let pass = 0; pass < ATTEMPTS + 3; pass++) {
				await engine.drain();
				clock.advance(DAY);
			}
			clock.advance(RETENTION * 10);
			await engine.drain();
			expect(runs).toBe(ATTEMPTS);
			const row = await rowOf(id);
			expect([row?.status, row?.attempts, row?.lastError]).toEqual([
				"dead",
				ATTEMPTS,
				"Error: down",
			]);
			const dead = lines.filter(({ event }) => event === "delivery-dead");
			expect(dead.map(({ level, fields }) => [level, fields.id])).toEqual([
				["error", id],
			]);
		});

		it("gives up at once on what can never succeed (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
		}) => {
			const id = await storeOne();
			const report = await engineOf(() => {
				throw new DeliveryRejected({
					source: "contract",
					details: { reason: "not the shape it had" },
				});
			}).drain();
			expect(report.dead).toBe(1);
			const row = await rowOf(id);
			expect([row?.status, row?.attempts, row?.lastError]).toEqual([
				"dead",
				1,
				"DeliveryRejected: not the shape it had",
			]);
		});

		it("a worker stopped between the handler and the mark has its delivery run again after the lease (#484)", async ({
			Deliveries,
			engineOf,
			storeOne,
			rowOf,
			clock,
		}) => {
			const id = await storeOne();
			const ids: string[] = [];
			const handle = (message: DeliveryMessage) => {
				ids.push(message.id);
			};
			const stopped = engineOf(handle, {
				repository: overriding(Deliveries, {
					update: async (row) => {
						if (row.status === "done") throw new Error("stopped");
						return Deliveries.update(row as never);
					},
				}),
			});
			expect((await failure(stopped.drain())) instanceof Error).toBe(true);
			const engine = engineOf(handle);
			clock.advance(LEASE - 1);
			await engine.drain();
			expect(ids).toEqual([id]);
			clock.advance(1);
			expect((await engine.drain()).done).toBe(1);
			expect(ids).toEqual([id, id]);
			expect((await rowOf(id))?.attempts).toBe(2);
		});

		it("a worker stopped on the last attempt leaves a dead delivery, not run again (#484)", async ({
			Deliveries,
			engineOf,
			storeOne,
			rowOf,
			clock,
		}) => {
			const id = await storeOne();
			let runs = 0;
			const handle = () => {
				runs++;
			};
			const target = { maxAttempts: 1 };
			await failure(
				engineOf(handle, {
					target,
					repository: overriding(Deliveries, {
						update: async (row) => {
							if (row.status === "done") throw new Error("stopped");
							return Deliveries.update(row as never);
						},
					}),
				}).drain(),
			);
			clock.advance(LEASE);
			expect((await engineOf(handle, { target }).drain()).dead).toBe(1);
			expect(runs).toBe(1);
			const row = await rowOf(id);
			expect([row?.status, row?.lastError]).toEqual(["dead", "lease expired"]);
		});

		it("a worker whose lease ended leaves the delivery to the one that took it (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			clock,
			events,
		}) => {
			const id = await storeOne();
			const [entered, held] = [gate(), gate()];
			const slow = engineOf(async () => {
				entered.open();
				await held.passed;
			}).drain();
			await entered.passed;
			clock.advance(LEASE);
			expect((await engineOf(() => {}).drain()).done).toBe(1);
			const taken = await rowOf(id);
			held.open();
			const report = await slow;
			expect([report.done, report.lost]).toEqual([0, 1]);
			expect(await rowOf(id)).toEqual(taken);
			expect(events()).toEqual(["delivery-done", "delivery-lease-lost"]);
		});

		it("a worker whose lease ended still marks a delivery nobody took (#484)", async ({
			engineOf,
			storeOne,
			statusOf,
			clock,
		}) => {
			const id = await storeOne();
			const [entered, held] = [gate(), gate()];
			const slow = engineOf(async () => {
				entered.open();
				await held.passed;
			}).drain();
			await entered.passed;
			clock.advance(LEASE * 2);
			held.open();
			expect((await slow).done).toBe(1);
			expect(await statusOf(id)).toBe("done");
		});

		it("keeps the order of a chain, and a dead one lets the next go (#484)", async ({
			engineOf,
			store,
			clock,
		}) => {
			const chain = (name: string) =>
				["a", "b", "c"].map((step) => ({
					payload: `${name}${step}`,
					chain: name,
				}));
			await store(...chain("1"));
			const order: unknown[] = [];
			const engine = engineOf(({ payload, attempt }) => {
				order.push(payload);
				if (payload === "1a" && attempt === 1) throw new Error("not yet");
				if (payload === "2a") {
					throw new DeliveryRejected({
						source: "contract",
						details: { reason: "never" },
					});
				}
			});
			await engine.drain();
			expect(order).toEqual(["1a"]);
			clock.advance(10_000);
			await engine.drain();
			expect(order).toEqual(["1a", "1a", "1b", "1c"]);
			order.length = 0;
			await store(...chain("2"));
			await engine.drain();
			expect(order).toEqual(["2a", "2b", "2c"]);
		});

		it("a worker stopped after it let the next go does not run the next twice (#484)", async ({
			Deliveries,
			engineOf,
			store,
			statusOf,
			clock,
		}) => {
			const [first, second] = (
				await store({ payload: "a", chain: "x" }, { payload: "b", chain: "x" })
			).map(({ id }) => id) as [string, string];
			const order: unknown[] = [];
			const handle = ({ payload }: DeliveryMessage) => {
				order.push(payload);
			};
			await failure(
				engineOf(handle, {
					repository: overriding(Deliveries, {
						update: async (row) => {
							if (row.id === first && row.status === "done") {
								throw new Error("stopped");
							}
							return Deliveries.update(row as never);
						},
					}),
				}).drain(),
			);
			expect(order).toEqual(["a", "b"]);
			clock.advance(LEASE);
			await engineOf(handle).drain();
			expect(order).toEqual(["a", "b", "a"]);
			expect([await statusOf(first), await statusOf(second)]).toEqual([
				"done",
				"done",
			]);
		});

		it("a next the store fails to let go does not run the one before it again (#484)", async ({
			Deliveries,
			engineOf,
			store,
			rowOf,
			lines,
		}) => {
			const [first, second, third, fourth] = (
				await store(
					{ payload: "a", chain: "x" },
					{ payload: "b", chain: "x" },
					{ payload: "c", chain: "y" },
					{ payload: "d", chain: "y" },
				)
			).map(({ id }) => id) as [string, string, string, string];
			const order: unknown[] = [];
			const handle = ({ payload }: DeliveryMessage) => {
				order.push(payload);
				if (payload === "c") {
					throw new DeliveryRejected({
						source: "contract",
						details: { reason: "never" },
					});
				}
			};
			const engine = engineOf(handle, {
				repository: overriding(Deliveries, {
					update: async (row) => {
						if (row.id === second || row.id === fourth) {
							throw new Error("no answer");
						}
						return Deliveries.update(row as never);
					},
				}),
			});
			for (let pass = 0; pass < 3; pass++) {
				const error = await failure(engine.drain());
				expect((error as Error).message).toBe("no answer");
			}
			expect([...order].sort()).toEqual(["a", "c"]);
			const statuses = async () =>
				await Promise.all(
					[first, second, third, fourth].map(
						async (id) => (await rowOf(id))?.status,
					),
				);
			expect(await statuses()).toEqual(["done", "held", "dead", "held"]);
			expect(
				lines.some(
					({ event, fields }) =>
						event === "delivery-drain-failed" && fields.id === second,
				),
			).toBe(true);

			// Whoever comes next, in this process or another, finds what is owed.
			order.length = 0;
			expect((await engineOf(handle).drain()).done).toBe(2);
			expect([...order].sort()).toEqual(["b", "d"]);
			expect(await statuses()).toEqual(["done", "done", "dead", "done"]);
			const ended = [await rowOf(first), await rowOf(third)];
			expect(ended.map((row) => row?.claimedBy)).toEqual([
				undefined,
				undefined,
			]);
			expect(ended.map((row) => row?.attempts)).toEqual([1, 1]);
		});

		it("a stored row the entity refuses does not hold its queue, nor the one before it (#484)", async ({
			provider,
			engineOf,
			store,
			statusOf,
			at,
			lines,
		}) => {
			const [alone] = (await store({ dueAt: at(-1) })).map(({ id }) => id);
			const [before, next] = (
				await store({ chain: "x" }, { chain: "x" }, {})
			).map(({ id }) => id) as [string, string];
			const bad = new Set<unknown>([alone, next]);
			type Rows = Awaited<ReturnType<IRepositoryProvider["findMany"]>>;
			const spoil = (rows: Rows): Rows =>
				rows.map((row) =>
					bad.has(row.id) ? { ...row, kind: "of a newer version" } : row,
				);
			// What a newer version wrote, as an older one reads it.
			const older = deliveriesOf({
				provider: Object.create(provider, {
					findMany: {
						value: async (...args: Parameters<typeof provider.findMany>) =>
							spoil(await provider.findMany(...args)),
					},
					findOne: {
						value: async (...args: Parameters<typeof provider.findOne>) => {
							const row = await provider.findOne(...args);
							return row === undefined ? undefined : spoil([row])[0];
						},
					},
				}) as IRepositoryProvider,
			});
			let runs = 0;
			const engine = engineOf(
				() => {
					runs++;
				},
				{ repository: older },
			);
			expect((await engine.drain()).done).toBe(2);
			expect((await engine.drain()).done).toBe(0);
			expect(runs).toBe(2);
			expect(await statusOf(before)).toBe("done");
			expect(
				lines
					.filter(({ event }) => event === "delivery-unreadable")
					.map(({ fields }) => fields.id)
					.sort(),
			).toEqual([alone, next].sort());
			// The version that can read them runs both.
			expect((await engineOf(() => {}).drain()).done).toBe(2);
		});

		it("stores a key once, until the delivery that holds it is removed (#484)", async ({
			engineOf,
			store,
			clock,
		}) => {
			const [first] = await store({ key: "tick" });
			expect(await store({ key: "tick" })).toEqual([
				{ id: first?.id, stored: false },
			]);
			const engine = engineOf(() => {});
			expect((await engine.drain()).done).toBe(1);
			expect((await store({ key: "tick" }))[0]?.stored).toBe(false);
			clock.advance(RETENTION);
			expect((await engine.drain()).removed).toBe(1);
			expect((await store({ key: "tick" }))[0]?.stored).toBe(true);
		});

		it("removes only what is done and past its retention (#484)", async ({
			Deliveries,
			engineOf,
			at,
		}) => {
			const create = async (status: string, dueAt: string) =>
				(
					await Deliveries.create({
						kind: "publish",
						queue: "events",
						target: "realtime",
						payload: {},
						attempts: 0,
						status,
						dueAt,
					} as never)
				).id;
			const over = await create("done", at(0));
			const kept = [
				await create("done", at(1)),
				await create("pending", at(DAY)),
				await create("held", at(-DAY * 400)),
				await create("dead", at(-DAY * 400)),
			];
			expect((await engineOf(() => {}).drain()).removed).toBe(1);
			expect(await Deliveries.findById(over)).toBe(undefined);
			for (const id of kept) {
				expect((await Deliveries.findById(id))?.id).toBe(id);
			}
		});

		it("retries and discards what is dead, and one of the two wins a race (#484)", async ({
			engineOf,
			store,
			storeOne,
			rowOf,
			statusOf,
		}) => {
			let down = true;
			const engine = engineOf(
				() => {
					if (down) throw new Error("down");
				},
				{ target: { maxAttempts: 1 } },
			);
			const [retried, discarded, raced] = [
				await storeOne(),
				await storeOne({ key: "held" }),
				await storeOne(),
			];
			expect((await engine.drain()).dead).toBe(3);
			down = false;

			await engine.retry(retried);
			const again = await rowOf(retried);
			expect([again?.status, again?.attempts]).toEqual(["pending", 0]);
			await engine.discard(discarded);
			const race = await Promise.allSettled([
				engine.retry(raced),
				engineOf(() => {}).discard(raced),
			]);
			expect(race.map(({ status }) => status).sort()).toEqual([
				"fulfilled",
				"rejected",
			]);
			const won = race[0]?.status === "fulfilled" ? "pending" : "done";
			expect(await statusOf(raced)).toBe(won);

			const report = await engine.drain();
			expect(report.done).toBe(won === "pending" ? 2 : 1);
			expect(await statusOf(discarded)).toBe(undefined);
			expect((await store({ key: "held" }))[0]?.stored).toBe(true);
			// Neither takes a delivery that is not dead.
			expect((await failure(engine.retry(retried))) instanceof Error).toBe(
				true,
			);
			expect((await failure(engine.discard(retried))) instanceof Error).toBe(
				true,
			);
		});

		it("never runs more of a queue than its concurrency, and a full one does not hold another (#484)", async ({
			engineOf,
			store,
		}) => {
			await store(
				...Array.from({ length: 6 }, () => ({ queue: "slow", target: "slow" })),
				...Array.from({ length: 3 }, () => ({ queue: "fast", target: "fast" })),
			);
			const [full, others, held] = [counter(2), counter(3), gate()];
			let running = 0;
			let most = 0;
			const draining = engineOf(
				async ({ target }) => {
					if (target === "fast") {
						others.hit();
						return;
					}
					running++;
					most = Math.max(most, running);
					full.hit();
					await held.passed;
					running--;
				},
				{ queues: { slow: { concurrency: 2 }, fast: { concurrency: 1 } } },
			).drain();
			await full.reached;
			// The fast queue ends while every place of the slow one is taken.
			await others.reached;
			expect(running).toBe(2);
			held.open();
			expect((await draining).done).toBe(9);
			expect(most).toBe(2);
		});

		it("puts off a target this process does not know, and the rest of the queue goes on (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			statusOf,
			at,
			clock,
			events,
		}) => {
			const unknown = await storeOne({ target: "newer", dueAt: at(-1) });
			const known = await storeOne();
			const behind = engineOf(() => {}, {
				queues: { events: { concurrency: 1 } },
				targetOf: (_kind, target) =>
					target === "newer"
						? undefined
						: { ...DEFAULT_ATTEMPTS, handle: async () => {} },
			});
			const report = await behind.drain();
			expect([report.done, report.failed]).toEqual([1, 1]);
			expect(await statusOf(known)).toBe("done");
			const row = await rowOf(unknown);
			expect([row?.status, row?.dueAt, row?.claimedBy]).toEqual([
				"pending",
				at(60_000),
				undefined,
			]);
			expect(row?.attempts).toBe(0);
			expect(events()).toEqual(["delivery-unknown-target", "delivery-done"]);
			// It never dies for it: the process that knows the target runs it.
			for (let pass = 0; pass < ATTEMPTS; pass++) {
				clock.advance(DAY / 24);
				await behind.drain();
			}
			clock.advance(DAY / 24);
			// And it has all its attempts: the first that fails is the first.
			const attempts: number[] = [];
			const knows = engineOf(({ attempt }) => {
				attempts.push(attempt);
				if (attempt === 1) throw new Error("not yet");
			});
			expect((await knows.drain()).failed).toBe(1);
			expect(await statusOf(unknown)).toBe("pending");
			clock.advance(10_000);
			expect((await knows.drain()).done).toBe(1);
			expect(attempts).toEqual([1, 2]);
		});

		it("a delivery the store refuses to claim does not hold the rest of its queue (#484)", async ({
			Deliveries,
			engineOf,
			storeOne,
			store,
			statusOf,
			at,
			lines,
		}) => {
			const refused = await storeOne({ dueAt: at(-1) });
			await store({}, {}, {});
			let runs = 0;
			const engine = engineOf(
				() => {
					runs++;
				},
				{
					queues: { events: { concurrency: 1 } },
					repository: overriding(Deliveries, {
						update: async (row) => {
							if (row.id === refused) throw new Error("refused");
							return Deliveries.update(row as never);
						},
					}),
				},
			);
			const error = await failure(engine.drain());
			expect((error as Error).message).toBe("refused");
			expect(runs).toBe(3);
			expect(await statusOf(refused)).toBe("pending");
			expect(
				lines
					.filter(({ event }) => event === "delivery-drain-failed")
					.map(({ fields }) => fields.id),
			).toEqual([refused]);
		});

		it("a process does not run again what it still runs after the lease (#484)", async ({
			engineOf,
			storeOne,
			rowOf,
			clock,
			events,
		}) => {
			const id = await storeOne();
			const [entered, held] = [gate(), gate()];
			let runs = 0;
			const engine = engineOf(async () => {
				runs++;
				entered.open();
				await held.passed;
			});
			const slow = engine.drain();
			await entered.passed;
			for (let pass = 0; pass < 3; pass++) {
				clock.advance(LEASE);
				expect((await engine.drain()).done).toBe(0);
			}
			held.open();
			expect((await slow).done).toBe(1);
			expect(runs).toBe(1);
			const row = await rowOf(id);
			expect([row?.status, row?.attempts]).toEqual(["done", 1]);
			expect(events()).toEqual(["delivery-overdue", "delivery-done"]);
		});

		it("a pass that waits for a place ends when its time is over (#484)", async ({
			engineOf,
			store,
			clock,
		}) => {
			await store({}, {});
			const [entered, held, asked] = [gate(), gate(), gate()];
			let tell = () => {};
			const engine = engineOf(
				async () => {
					entered.open();
					await held.passed;
				},
				{
					queues: { events: { concurrency: 1 } },
					wait: (_ms, signal) =>
						new Promise((resolve) => {
							signal.addEventListener("abort", () => resolve(), { once: true });
							tell = resolve;
							asked.open();
						}),
				},
			);
			const first = engine.drain();
			await entered.passed;
			const second = engine.drain({ until: clock.now() + 1000 });
			await asked.passed;
			clock.advance(1000);
			tell();
			const report = await second;
			expect([report.done, report.more]).toEqual([0, true]);
			held.open();
			expect((await first).done).toBe(2);
		});

		it("says there may be more when a full read gave nothing to claim (#484)", async ({
			provider,
			engineOf,
			store,
		}) => {
			await store(...Array.from({ length: 120 }, () => ({})));
			let seen: ReturnType<IRepositoryProvider["findMany"]> | undefined;
			const behind = deliveriesOf({
				provider: Object.create(provider, {
					findMany: {
						value: (
							...[context, query]: Parameters<typeof provider.findMany>
						) => {
							if (query?.where?.status !== "pending") {
								return provider.findMany(context, query);
							}
							seen ??= provider.findMany(context, query);
							return seen;
						},
					},
				}) as IRepositoryProvider,
			});
			const report = await engineOf(() => {}, { repository: behind }).drain();
			expect([report.done, report.more]).toEqual([50, true]);
		});

		it("a read that is behind runs nothing twice, and the pass ends (#484)", async ({
			provider,
			engineOf,
			store,
		}) => {
			await store({}, {}, {});
			let seen: ReturnType<IRepositoryProvider["findMany"]> | undefined;
			// Answers every read of the queue with the first one, as an index that
			// has not caught up does.
			const behind = deliveriesOf({
				provider: Object.create(provider, {
					findMany: {
						value: (
							...[context, query]: Parameters<typeof provider.findMany>
						) => {
							if (query?.where?.status !== "pending") {
								return provider.findMany(context, query);
							}
							seen ??= provider.findMany(context, query);
							return seen;
						},
					},
				}) as IRepositoryProvider,
			});
			let runs = 0;
			const engine = engineOf(
				() => {
					runs++;
				},
				{ repository: behind },
			);
			expect((await engine.drain()).done).toBe(3);
			expect((await engine.drain()).done).toBe(0);
			expect(runs).toBe(3);
		});

		it("the worker delivers until it is stopped, and stop waits for what runs, up to its grace (#484)", async ({
			engineOf,
			storeOne,
			statusOf,
			clock,
			events,
		}) => {
			const first = await storeOne();
			let [entered, held] = [gate(), gate()];
			const engine = engineOf(
				async () => {
					entered.open();
					await held.passed;
				},
				// The grace of 10 ms is over at once; every other wait, never.
				{
					wait: (ms, signal) =>
						ms === 10 ? Promise.resolve() : untilAborted(ms, signal),
				},
			);
			engine.start();
			await entered.passed;
			let stopped = false;
			const stopping = engine.stop().then(() => {
				stopped = true;
			});
			const late = await storeOne();
			expect(stopped).toBe(false);
			held.open();
			await stopping;
			expect(await statusOf(first)).toBe("done");
			expect(await statusOf(late)).toBe("pending");

			[entered, held] = [gate(), gate()];
			engine.start();
			await entered.passed;
			await engine.stop({ grace: 10 });
			expect(events()).toEqual(["delivery-done", "delivery-stop-timeout"]);
			clock.advance(LEASE);
			expect((await engineOf(() => {}).drain()).done).toBe(1);
			expect(await statusOf(late)).toBe("done");
			held.open();
			// What was left behind finds its delivery taken, and ends.
			await engine.stop();
			expect(events().at(-1)).toBe("delivery-lease-lost");
		});

		it("reads by its index, never by a scan (#484)", async ({ Deliveries }) => {
			for (const status of ["pending", "done", "dead"] as const) {
				expect(
					await Deliveries.explain({
						where: { queue: "events", status },
						orderBy: [{ key: "dueAt" }],
					}),
				).toEqual({ access: "index", index: "byDue" });
			}
			expect(
				(await failure(
					Deliveries.findMany({ where: { target: "realtime" } }),
				)) instanceof Error,
			).toBe(true);
		});

		it("with transactions, a call that rolls back leaves no delivery, and a repeated key does not undo the rest (#484)", async ({
			provider,
			Deliveries,
			storeOne,
			engineOf,
		}) => {
			const { transaction, capabilities } = provider;
			const enabled = options.transactions ?? capabilities?.transactions;
			if (enabled !== true || transaction === undefined) return;
			const draft = {
				kind: "publish",
				queue: "events",
				target: "realtime",
				payload: {},
			} as const;
			const call = (
				drafts: readonly DeliveryDraft[],
				then: () => void = () => {},
			) =>
				transaction.call(provider, async (scoped) => {
					const receipts = await deliveryWriterOf(Deliveries, {
						providers: new Map([[provider, scoped]]),
					}).write(drafts);
					then();
					return receipts.map(({ stored }) => stored);
				});
			const error = await failure(
				call([draft, { ...draft, key: "new" }], () => {
					throw new Error("rolled back");
				}),
			);
			expect((error as Error).message).toBe("rolled back");
			expect((await engineOf(() => {}).drain()).done).toBe(0);

			await storeOne({ key: "tick" });
			expect(
				await call([
					draft,
					{ ...draft, key: "tick" },
					{ ...draft, key: "new" },
				]),
			).toEqual([true, false, true]);
			expect((await engineOf(() => {}).drain()).done).toBe(3);
		});

		it("runs a job with the input it was given, again after a failure, and keeps the dead one with its key (#486)", async ({
			provider,
			rowOf,
			clock,
		}) => {
			const runs: object[] = [];
			const app = mailApplication(provider, false, (run) => {
				runs.push(run);
				if (run.to === "down") throw new Error("no route");
			});
			const { mail } = app.jobs;
			const up = await mail.enqueue({ to: "up" });
			expect((await app.deliveries.drain()).done).toBe(1);
			expect(runs).toEqual([{ to: "up", id: up.id, attempt: 1 }]);

			const down = await mail.enqueue({ to: "down" }, { key: "down" });
			expect((await app.deliveries.drain()).failed).toBe(1);
			clock.advance(1000);
			expect((await app.deliveries.drain()).dead).toBe(1);
			expect((await rowOf(down.id))?.attempts).toBe(2);
			expect(await mail.enqueue({ to: "down" }, { key: "down" })).toEqual({
				id: down.id,
				stored: false,
			});
			await app.deliveries.discard(down.id);
			await app.deliveries.drain();
			expect((await mail.enqueue({ to: "down" }, { key: "down" })).stored).toBe(
				true,
			);
		});

		it("two instances store the tick of a schedule once, and one of them runs it (#198)", async ({
			provider,
			Deliveries,
			clock,
		}) => {
			const runs: object[] = [];
			const instances = [0, 1].map(() =>
				mailApplication(provider, false, (run) => {
					runs.push(run);
				}),
			);
			const pass = () =>
				Promise.all(instances.map(({ deliveries }) => deliveries.drain()));
			// A Monday, as the two weeks after it are.
			clock.set("2027-01-04T09:00:00Z");
			await pass();
			await pass();
			clock.set("2027-01-11T09:30:00Z");
			await pass();
			// That of the week before was removed, and did not come back.
			const rows = await Deliveries.findMany({
				where: { queue: "mails", status: "done" },
			});
			expect(rows.map(({ key }) => key)).toEqual([
				"schedule:weekly:2027-01-11T09:00:00.000Z",
			]);
			// Too late for this one.
			clock.set("2027-01-18T10:00:00Z");
			await pass();
			expect(runs.length).toBe(2);
		});

		it("with transactions, a command that rolls back leaves no job, and a repeated key does not undo it (#486)", async ({
			provider,
		}) => {
			const enabled =
				options.transactions ?? provider.capabilities?.transactions;
			if (enabled !== true || provider.transaction === undefined) return;
			const sent: string[] = [];
			const app = mailApplication(provider, true, ({ to }) => {
				sent.push(to);
			});
			const ask = (fails: boolean) =>
				app.commands.Mails.run("ask", { to: "ana", fails });
			expect((await failure(ask(true))) instanceof Error).toBe(true);
			expect((await app.deliveries.drain()).done).toBe(0);
			expect(await ask(false)).toEqual({ stored: true });
			expect(await ask(false)).toEqual({ stored: false });
			expect((await app.deliveries.drain()).done).toBe(1);
			expect(sent).toEqual(["ana"]);
		});
	});
}
