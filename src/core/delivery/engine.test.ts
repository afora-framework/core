import { describe, expect, test } from "bun:test";
import { deliveriesOf } from "../../std/delivery";
import { manualClock } from "../../testing/clock";
import { inMemoryProvider } from "../repository/in-memory";
import { withRuntime } from "../runtime-scope";
import { memoryTracer } from "../tracing/tracing";
import { DEFAULT_ATTEMPTS } from "./backoff";
import { deliveryEngineOf } from "./engine";
import { InvalidDeliveryRequest } from "./engine-exceptions";
import { DeliveryRejected } from "./exceptions";
import { publishTargetOf } from "./publish";
import type {
	DeliveryDraft,
	DeliveryMessage,
} from "./types/delivery.interface";
import type { DeliveryEngineSettings } from "./types/engine.interface";
import { timerWait } from "./worker";
import { deliveryWriterOf } from "./write";

/** What the contract does not cover: the options, the log, the trace, the worker. */
const fixture = (
	given: Partial<DeliveryEngineSettings> & {
		readonly handle?: (message: DeliveryMessage) => Promise<void>;
	} = {},
) => {
	const { handle = async () => {}, ...settings } = given;
	const Deliveries = deliveriesOf({ provider: inMemoryProvider() });
	const lines: [string, Readonly<Record<string, unknown>>][] = [];
	const line = (event: string, fields = {}) => {
		lines.push([event, fields]);
	};
	const engine = deliveryEngineOf({
		source: "test",
		repository: Deliveries,
		queues: { events: { concurrency: 1 }, other: { concurrency: 1 } },
		targetOf: () => ({ ...DEFAULT_ATTEMPTS, handle }),
		retention: 86_400_000,
		logger: { debug: line, info: line, warn: line, error: line },
		...settings,
	});
	const store = async (...drafts: Partial<DeliveryDraft>[]) =>
		(
			await deliveryWriterOf(Deliveries).write(
				drafts.map((draft) => ({
					kind: "publish",
					queue: "events",
					target: "realtime",
					payload: { secret: "s3cret" },
					...draft,
				})),
			)
		).map(({ id }) => id);
	return { Deliveries, engine, lines, store };
};

const inTime = (
	body: (clock: ReturnType<typeof manualClock>) => Promise<void>,
) => {
	const clock = manualClock();
	return withRuntime({ clock }, () => body(clock));
};

describe("drain", () => {
	test("until stops it from claiming, and the report says there may be more (#484)", () =>
		inTime(async (clock) => {
			let runs = 0;
			const { engine, store, Deliveries } = fixture({
				handle: async () => {
					runs++;
					clock.advance(1000);
				},
			});
			await store({}, {}, {});
			const report = await engine.drain({ until: clock.now() + 1500 });
			expect([runs, report.done, report.more]).toEqual([2, 2, true]);
			// The third was not claimed: it spent no attempt.
			const left = await Deliveries.findMany({
				where: { queue: "events", status: "pending" },
				orderBy: [{ key: "dueAt" }],
			});
			expect(left.map(({ attempts }) => attempts)).toEqual([0]);
			const rest = await engine.drain({ until: () => runs === 3 });
			expect(rest.done).toBe(1);
		}));

	test("drains only the queues it is given (#484)", async () => {
		const { engine, store } = fixture();
		await store({ queue: "events" }, { queue: "other" });
		expect((await engine.drain({ queues: ["other"] })).done).toBe(1);
		expect((await engine.drain()).done).toBe(1);
	});

	test("takes more than one read of a queue (#484)", async () => {
		const { engine, store } = fixture({
			queues: { events: { concurrency: 7 } },
		});
		await store(...Array.from({ length: 120 }, () => ({})));
		expect((await engine.drain()).done).toBe(120);
	});

	test("a failure retried with no backoff is for the next pass (#484)", () =>
		inTime(async (clock) => {
			let runs = 0;
			const { engine, store } = fixture({
				targetOf: () => ({
					...DEFAULT_ATTEMPTS,
					backoff: () => 0,
					handle: async () => {
						runs++;
						throw new Error("down");
					},
				}),
			});
			await store({});
			expect((await engine.drain()).failed).toBe(1);
			expect(runs).toBe(1);
			clock.advance(1);
			await engine.drain();
			expect(runs).toBe(2);
		}));

	test("a page of deliveries that cannot be claimed does not hold those after it (#484)", () =>
		inTime(async (clock) => {
			const provider = inMemoryProvider();
			const refused = new Set<string>();
			const repository = deliveriesOf({
				provider: {
					...provider,
					update: async (context, data, ...rest) => {
						if (refused.has(data.id as string)) throw new Error("refused");
						return provider.update(context, data, ...rest);
					},
				},
			});
			const { engine, lines } = fixture({ repository });
			const write = async (count: number) =>
				(
					await deliveryWriterOf(repository).write(
						Array.from({ length: count }, () => ({
							kind: "publish" as const,
							queue: "events",
							target: "realtime",
							payload: {},
						})),
					)
				).map(({ id }) => id);
			for (const id of await write(60)) refused.add(id);
			clock.advance(1);
			const [last] = await write(1);
			for (let pass = 0; pass < 2; pass++) {
				await engine.drain().catch(() => {});
			}
			expect((await repository.findById(last as string))?.status).toBe("done");
			// Each is tried once, then left alone for a while.
			const failed = lines.filter(([event]) => event.endsWith("drain-failed"));
			expect(failed).toHaveLength(60);
			refused.clear();
			clock.advance(10_000);
			expect((await engine.drain()).done).toBe(60);
		}));

	test("until as a function is asked while the pass waits for a place (#484)", async () => {
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const asked = Promise.withResolvers<() => void>();
		const { engine, store } = fixture({
			handle: async () => {
				entered.resolve();
				await held.promise;
			},
			wait: (_ms, signal) =>
				new Promise<void>((resolve) => {
					signal.addEventListener("abort", () => resolve(), { once: true });
					asked.resolve(resolve);
				}),
		});
		await store({}, {});
		const first = engine.drain();
		await entered.promise;
		let over = false;
		const second = engine.drain({ until: () => over });
		const tell = await asked.promise;
		over = true;
		tell();
		expect((await second).more).toBe(true);
		held.resolve();
		expect((await first).done).toBe(2);
	});

	test("rejects when the store fails, and logs it (#484)", async () => {
		const broken = deliveriesOf({
			provider: {
				...inMemoryProvider(),
				findMany: async () => {
					throw new Error("no connection");
				},
			},
		});
		const { engine, lines } = fixture({ repository: broken });
		await expect(engine.drain({ queues: ["events"] })).rejects.toThrow(
			"no connection",
		);
		expect(lines.map(([event]) => event)).toEqual(["delivery-drain-failed"]);
	});

	test("runs beforeDrain first, with the time of the pass (#484)", () =>
		inTime(async (clock) => {
			const times: number[] = [];
			const given = fixture({
				beforeDrain: async (now) => {
					times.push(now);
					await given.store({});
				},
			});
			expect((await given.engine.drain()).done).toBe(1);
			expect(times).toEqual([clock.now()]);
		}));

	test("refuses a queue it does not have and an until it cannot read (#484)", async () => {
		const { engine } = fixture();
		await expect(engine.drain({ queues: ["evnts"] })).rejects.toThrow(
			'No queue "evnts": expected events, other.',
		);
		await expect(
			engine.drain({ until: new Date("not a date") }),
		).rejects.toThrow(InvalidDeliveryRequest);
	});

	test("refuses an empty list of queues, in drain and in start (#484)", async () => {
		const { engine } = fixture();
		await expect(engine.drain({ queues: [] })).rejects.toThrow(
			"Expected queues to name one at least",
		);
		expect(() => engine.start({ queues: [] })).toThrow(InvalidDeliveryRequest);
	});

	test("a date past the last one it can store is that one (#484)", () =>
		inTime(async () => {
			let runs = 0;
			const { engine, store, Deliveries } = fixture({
				retention: Number.MAX_VALUE,
				handle: async () => {
					runs++;
				},
			});
			const [id] = await store({});
			expect((await engine.drain()).done).toBe(1);
			await engine.drain();
			expect(runs).toBe(1);
			expect((await Deliveries.findById(id as string))?.dueAt).toBe(
				"9999-12-31T23:59:59.999Z",
			);
		}));

	test("a backoff that gives no date fails before the handler runs (#484)", async () => {
		let runs = 0;
		const { engine, store, Deliveries } = fixture({
			targetOf: () => ({
				...DEFAULT_ATTEMPTS,
				backoff: () => Number.NaN,
				handle: async () => {
					runs++;
				},
			}),
		});
		const [id] = await store({});
		await expect(engine.drain()).rejects.toThrow();
		expect(runs).toBe(0);
		expect((await Deliveries.findById(id as string))?.attempts).toBe(0);
	});

	test("what was refused once does not widen the reads for ever (#484)", () =>
		inTime(async (clock) => {
			const inner = inMemoryProvider();
			let down = false;
			const limits: number[] = [];
			const repository = deliveriesOf({
				provider: {
					...inner,
					update: async (...args) => {
						if (down) throw new Error("down");
						return inner.update(...args);
					},
					findMany: async (context, query) => {
						if (query?.where?.status === "pending") {
							limits.push(query.limit as number);
						}
						return inner.findMany(context, query);
					},
				},
			});
			const here = fixture({ repository });
			const elsewhere = fixture({ repository });
			for (let round = 0; round < 3; round++) {
				await deliveryWriterOf(repository).write(
					Array.from({ length: 20 }, () => ({
						kind: "publish" as const,
						queue: "events",
						target: "realtime",
						payload: {},
					})),
				);
				down = true;
				await here.engine.drain().catch(() => {});
				down = false;
				await elsewhere.engine.drain();
				clock.advance(10_000);
			}
			limits.length = 0;
			await here.engine.drain({ queues: ["events"] });
			expect(limits).toEqual([50]);
		}));

	test("unreadable rows, even a page of them, are logged once and read around (#484)", () =>
		inTime(async (clock) => {
			const inner = inMemoryProvider();
			const bad = new Set<unknown>();
			let reads = 0;
			const repository = deliveriesOf({
				provider: {
					...inner,
					findMany: async (context, query) => {
						reads++;
						const rows = await inner.findMany(context, query);
						// As a driver does with a payload that is not JSON.
						if (rows.some(({ id }) => bad.has(id))) {
							throw new SyntaxError("not JSON");
						}
						return rows;
					},
				},
			});
			const { engine, lines } = fixture({ repository });
			const write = async (count: number) =>
				(
					await deliveryWriterOf(repository).write(
						Array.from({ length: count }, () => ({
							kind: "publish" as const,
							queue: "events",
							target: "realtime",
							payload: {},
						})),
					)
				).map(({ id }) => id);
			const refused = await write(120);
			for (const id of refused) bad.add(id);
			clock.advance(1);
			await write(60);
			const first = await engine.drain({ queues: ["events"] });
			expect([first.done, first.more]).toEqual([60, false]);
			reads = 0;
			expect((await engine.drain({ queues: ["events"] })).more).toBe(false);
			// It knows where they end: one read to see that they are still there
			// and that the store answers, one past them, and those of the cleaning.
			expect(reads).toBeLessThan(8);
			// Repaired, they are found at once.
			bad.clear();
			expect((await engine.drain({ queues: ["events"] })).done).toBe(120);
			const seen = lines.filter(([event]) => event === "delivery-unreadable");
			expect(seen).toEqual([
				[
					"delivery-unreadable",
					{
						queue: "events",
						status: "pending",
						error: "UnexpectedError: not JSON",
					},
				],
			]);
		}));

	test("a row repaired in front of others that were not is found once their wait ends (#484)", () =>
		inTime(async (clock) => {
			const inner = inMemoryProvider();
			const bad = new Set<unknown>();
			const repository = deliveriesOf({
				provider: {
					...inner,
					findMany: async (context, query) =>
						(await inner.findMany(context, query)).map((row) =>
							bad.has(row.id) ? { ...row, kind: "unknown" } : row,
						),
				},
			});
			const { engine } = fixture({ repository });
			const ids: string[] = [];
			for (let row = 0; row < 3; row++) {
				const [receipt] = await deliveryWriterOf(repository).write([
					{ kind: "publish", queue: "events", target: "t", payload: row },
				]);
				ids.push(receipt?.id as string);
				clock.advance(1);
			}
			for (const id of ids) bad.add(id);
			expect((await engine.drain()).done).toBe(0);
			// One stored with an earlier date, as a slow transaction does, is not
			// taken for one of them.
			await deliveryWriterOf(repository).write([
				{
					kind: "publish",
					queue: "events",
					target: "t",
					payload: "early",
					dueAt: new Date(clock.now() - 1000).toISOString(),
				},
			]);
			expect((await engine.drain()).done).toBe(1);
			bad.delete(ids[0]);
			clock.advance(60_000);
			expect((await engine.drain()).done).toBe(1);
		}));

	test("a next the driver cannot read does not make the passes reject (#484)", () =>
		inTime(async () => {
			const inner = inMemoryProvider();
			let bad: unknown;
			const repository = deliveriesOf({
				provider: {
					...inner,
					findOne: async (context, query) => {
						const row = await inner.findOne(context, query);
						if (row !== undefined && row.id === bad) {
							throw new SyntaxError("not JSON");
						}
						return row;
					},
				},
			});
			const { engine, lines } = fixture({ repository });
			const draft = {
				kind: "publish" as const,
				queue: "events",
				target: "t",
				payload: {},
				chain: "x",
			};
			const receipts = await deliveryWriterOf(repository).write([draft, draft]);
			bad = receipts[1]?.id;
			expect((await engine.drain()).done).toBe(1);
			await engine.drain();
			expect(lines.filter(([event]) => event !== "delivery-done")).toEqual([
				[
					"delivery-unreadable",
					expect.objectContaining({ id: bad, status: "held" }),
				],
			]);
			bad = undefined;
			expect((await engine.drain()).done).toBe(1);
		}));

	for (const status of ["dead", "done"] as const) {
		test(`a page of ${status} deliveries that owe their next does not hold the one after them (#484)`, () =>
			inTime(async () => {
				const inner = inMemoryProvider();
				const down = new Set<unknown>();
				const repository = deliveriesOf({
					provider: {
						...inner,
						update: async (context, data, ...rest) => {
							if (down.has(data.id)) throw new Error("refused");
							return inner.update(context, data, ...rest);
						},
					},
				});
				const ran: unknown[] = [];
				const { engine } = fixture({
					repository,
					handle: async ({ payload }) => {
						ran.push(payload);
						if (status === "dead" && payload !== "last") {
							throw new DeliveryRejected({
								source: "test",
								details: { reason: "never" },
							});
						}
					},
				});
				const receipts = await deliveryWriterOf(repository).write(
					Array.from({ length: 61 }, (_, n) =>
						["first", n === 60 ? "last" : "next"].map((payload) => ({
							kind: "publish" as const,
							queue: "events",
							target: "t",
							payload,
							chain: `${n}`,
						})),
					).flat(),
				);
				const nexts = receipts.filter((_, n) => n % 2 === 1);
				for (const { id } of nexts) down.add(id);
				await engine.drain().catch(() => {});
				down.delete(nexts.at(-1)?.id);
				await engine.drain().catch(() => {});
				expect(ran.at(-1)).toBe("last");
			}));
	}

	test("a discarded delivery that owes its next is removed by the next pass (#484)", () =>
		inTime(async () => {
			const inner = inMemoryProvider();
			let down: unknown;
			const repository = deliveriesOf({
				provider: {
					...inner,
					update: async (context, data, ...rest) => {
						if (data.id === down) throw new Error("refused");
						return inner.update(context, data, ...rest);
					},
				},
			});
			const { engine } = fixture({
				repository,
				handle: async ({ payload }) => {
					if (payload !== "first") return;
					throw new DeliveryRejected({
						source: "test",
						details: { reason: "never" },
					});
				},
			});
			const [first, next] = (
				await deliveryWriterOf(repository).write(
					["first", "next"].map((payload) => ({
						kind: "publish" as const,
						queue: "events",
						target: "t",
						payload,
						chain: "x",
					})),
				)
			).map(({ id }) => id);
			down = next;
			await engine.drain().catch(() => {});
			down = undefined;
			await engine.discard(first as string);
			const report = await engine.drain();
			expect([report.removed, report.done]).toEqual([1, 1]);
			expect(await repository.findById(first as string)).toBe(undefined);
		}));

	test("a finished row that cannot be read does not keep the others stored (#484)", () =>
		inTime(async (clock) => {
			const inner = inMemoryProvider();
			let bad: unknown;
			const repository = deliveriesOf({
				provider: {
					...inner,
					findMany: async (context, query) =>
						(await inner.findMany(context, query)).map((row) =>
							row.id === bad ? { ...row, kind: "unknown" } : row,
						),
				},
			});
			const { engine, lines } = fixture({ repository });
			const ids = (
				await deliveryWriterOf(repository).write(
					Array.from({ length: 3 }, () => ({
						kind: "publish" as const,
						queue: "events",
						target: "realtime",
						payload: {},
					})),
				)
			).map(({ id }) => id);
			await engine.drain();
			bad = ids[0];
			clock.advance(86_400_000);
			expect((await engine.drain()).removed).toBe(2);
			expect(
				lines
					.filter(([event]) => event === "delivery-unreadable")
					.map(([, { id, status }]) => [id, status]),
			).toEqual([[bad, "done"]]);
		}));
});

describe("log and trace", () => {
	test("a line names the delivery and never holds its payload (#484)", async () => {
		const { engine, store, lines } = fixture({
			handle: async ({ target }) => {
				if (target === "down") throw new Error("down");
			},
		});
		const [ok, down] = await store({}, { target: "down" });
		await engine.drain();
		expect(lines).toEqual([
			[
				"delivery-done",
				{
					id: ok,
					kind: "publish",
					queue: "events",
					target: "realtime",
					attempt: 1,
					ms: expect.any(Number),
				},
			],
			[
				"delivery-failed",
				{
					id: down,
					kind: "publish",
					queue: "events",
					target: "down",
					attempt: 1,
					ms: expect.any(Number),
					error: "Error: down",
					nextAt: expect.any(String),
				},
			],
		]);
		expect(JSON.stringify(lines)).not.toContain("s3cret");
	});

	test("lastError keeps at most 1 KiB, whole characters, and no NUL (#484)", async () => {
		const { engine, store, Deliveries } = fixture({
			handle: async () => {
				throw new Error(`\0${"é".repeat(2000)}`);
			},
		});
		const [id] = await store({});
		await engine.drain();
		const text = (await Deliveries.findById(id as string))?.lastError as string;
		const bytes = new TextEncoder().encode(text).length;
		expect(bytes).toBeGreaterThan(1020);
		expect(bytes).toBeLessThanOrEqual(1024);
		expect(text).toMatch(/^Error: é+$/);
	});

	test("a publisher may reject with anything (#484)", async () => {
		const opaque = new Proxy(
			{},
			{
				getPrototypeOf() {
					throw new Error("from the trap");
				},
			},
		);
		const named = Object.assign(new Error("odd name"), { name: Symbol("x") });
		const thrown = Object.defineProperty(new Error(), "message", {
			get() {
				throw new Error("from the getter");
			},
		});
		for (const [value, text] of [
			[Object.create(null), "Error: a value that has no text"],
			[named, "Error: odd name"],
			[thrown, "Error: a value that has no text"],
			[opaque, "Error: from the trap"],
			[undefined, "Error: undefined"],
		] as const) {
			const { engine, store, Deliveries } = fixture({
				tracer: memoryTracer(),
				handle: () => Promise.reject(value),
			});
			const [id] = await store({});
			expect((await engine.drain()).failed).toBe(1);
			const row = await Deliveries.findById(id as string);
			expect([row?.lastError, row?.claimedBy]).toEqual([text, undefined]);
		}
	});

	test("each attempt is a span of its own, without a value (#484)", async () => {
		const tracer = memoryTracer();
		const { engine, store } = fixture({
			tracer,
			handle: async ({ target }) => {
				if (target === "down") throw new Error("s3cret");
			},
		});
		await store({}, { target: "down" });
		await engine.drain();
		expect(
			tracer.spans.map(({ name, status, parent }) => [name, status, parent]),
		).toEqual([
			["delivery publish realtime", "ok", undefined],
			["delivery publish down", "error", undefined],
		]);
		expect(tracer.spans[0]?.attributes).toEqual({
			"afora.delivery.kind": "publish",
			"afora.delivery.target": "realtime",
			"afora.delivery.queue": "events",
			"afora.delivery.attempt": 1,
			"afora.outcome": "ok",
		});
		expect(JSON.stringify(tracer.spans)).not.toContain("s3cret");
	});
});

describe("start and stop", () => {
	/** A wait the test ends by hand, telling when the worker entered it. */
	const steps = () => {
		let next = Promise.withResolvers<() => void>();
		return {
			wait: (_ms: number, signal: AbortSignal) =>
				new Promise<void>((resolve) => {
					signal.addEventListener("abort", () => resolve(), { once: true });
					next.resolve(resolve);
				}),
			/** Resolves once the worker waits, with what ends the wait. */
			waiting: async () => {
				const go = await next.promise;
				next = Promise.withResolvers();
				return go;
			},
		};
	};

	test("the worker goes on after a pass that failed (#484)", async () => {
		let down = true;
		const delivered = Promise.withResolvers<void>();
		const refused = Promise.withResolvers<void>();
		const provider = inMemoryProvider();
		const repository = deliveriesOf({
			provider: {
				...provider,
				findMany: async (...args) => {
					if (down) {
						refused.resolve();
						throw new Error("no connection");
					}
					return provider.findMany(...args);
				},
			},
		});
		const { wait, waiting } = steps();
		const { engine, lines } = fixture({
			repository,
			wait,
			handle: async () => delivered.resolve(),
		});
		await deliveryWriterOf(repository).write([
			{ kind: "publish", queue: "events", target: "realtime", payload: {} },
		]);
		engine.start({ queues: ["events"] });
		let go = await waiting();
		await refused.promise;
		down = false;
		let ended = false;
		const end = delivered.promise.then(() => {
			ended = true;
			return () => {};
		});
		// A tick that finds the failed pass still ending leaves the queue to it.
		while (!ended) {
			go();
			go = await Promise.race([waiting(), end]);
		}
		await engine.stop();
		expect(lines.map(([event]) => event)).toEqual([
			"delivery-drain-failed",
			"delivery-done",
		]);
	});

	test("a delivery let go by the one before it does not wait for the next read (#484)", async () => {
		const last = Promise.withResolvers<void>();
		const { engine, store } = fixture({
			// Never ends by itself: only a wake does.
			wait: (_ms, signal) =>
				new Promise((resolve) => {
					signal.addEventListener("abort", () => resolve(), { once: true });
				}),
			handle: async ({ payload }) => {
				if (payload === 3) last.resolve();
			},
		});
		await store(
			{ payload: 1, chain: "x" },
			{ payload: 2, chain: "x" },
			{ payload: 3, chain: "x" },
		);
		engine.start();
		await last.promise;
		await engine.stop();
	});

	test("one worker at a time, and start again after stop (#484)", async () => {
		const { engine } = fixture({ wait: steps().wait });
		engine.start();
		expect(() => engine.start()).toThrow("The worker runs already");
		await engine.stop();
		engine.start();
		await engine.stop();
		await engine.stop();
	});

	test("refuses times a timer cannot wait (#484)", async () => {
		const { engine } = fixture();
		for (const every of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => engine.start({ every })).toThrow(InvalidDeliveryRequest);
		}
		await expect(engine.stop({ grace: 2 ** 31 })).rejects.toThrow(
			InvalidDeliveryRequest,
		);
	});

	test("the default wait ends at once when it is aborted (#484)", async () => {
		const nap = new AbortController();
		const waiting = timerWait(2 ** 30, nap.signal);
		nap.abort();
		await waiting;
		await timerWait(2 ** 30, nap.signal);
	});
});

describe("publishTargetOf", () => {
	const message: DeliveryMessage = {
		id: "d1",
		kind: "publish",
		queue: "events",
		target: "realtime",
		payload: { topic: "posts", event: { name: "created" } },
		attempt: 2,
		maxAttempts: 10,
		createdAt: "2026-01-01T00:00:00.000Z",
	};

	test("gives the publisher the event with the id and the attempt (#334)", async () => {
		const calls: unknown[][] = [];
		await publishTargetOf({
			publish: (...args: unknown[]) => {
				calls.push(args);
			},
		}).handle(message);
		expect(calls).toEqual([
			["posts", { name: "created" }, { id: "d1", attempt: 2 }],
		]);
	});

	test("rejects for good what is not a stored event (#334)", async () => {
		const target = publishTargetOf({ publish: () => {} });
		const payloads: readonly DeliveryMessage["payload"][] = [
			null,
			1,
			{},
			{ topic: "posts" },
			{ event: {} },
			{ topic: "posts", event: { name: "created" }, entity: "not JSON" },
		];
		for (const payload of payloads) {
			await expect(target.handle({ ...message, payload })).rejects.toThrow(
				"Expected a stored event",
			);
		}
	});
});
