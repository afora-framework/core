import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	CallAborted,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryLogProvider,
	memoryTracer,
	outputOf,
	repositoryOf,
	resetApplication,
	serviceOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { jobOf } from "../delivery/job";

afterEach(() => resetApplication());

const Nothing = blueprintOf(() => ({}));
const Text = blueprintOf((ctx) => ({ text: ctx.string }));
const Delta = blueprintOf((ctx) => ({ delta: ctx.string }));

const log: string[] = [];
const received: unknown[] = [];
const onPart = (part: unknown) => {
	received.push(part);
};
const reset = () => {
	log.length = 0;
	received.length = 0;
};

class Note extends useCaseOf({
	name: "Note",
	blueprint: Text,
	response: Nothing,
}) {
	override async execute() {
		log.push(this.input.text);
		return {};
	}
}

/** Waits for `gate`, which ignores the signal, between its two parts. */
let gate = Promise.withResolvers<void>();

class Slow extends useCaseOf({
	name: "Slow",
	blueprint: Nothing,
	response: Text,
	parts: Delta,
	dependencies: { note: Note },
}) {
	override async *execute() {
		try {
			yield { delta: "a" };
			await gate.promise;
			log.push("resumed");
			yield { delta: "b" };
			return { text: "done" };
		} finally {
			await this.dependencies.note({ text: "finally" });
		}
	}
}

class Quick extends useCaseOf({
	name: "Quick",
	blueprint: Nothing,
	response: Text,
	parts: Delta,
	dependencies: { note: Note },
}) {
	override async *execute() {
		try {
			log.push("started");
			yield { delta: "a" };
			log.push("went on");
			yield { delta: "b" };
			return { text: "done" };
		} finally {
			await this.dependencies.note({ text: "finally" });
		}
	}
}

const Chat = commandOf({
	name: "Chat",
	useCases: { slow: Slow, quick: Quick },
});

/** `controller.signal`, counting the listeners it holds. */
function counted(controller: AbortController) {
	const held = new Set<unknown>();
	const { signal } = controller;
	const add = signal.addEventListener.bind(signal);
	const remove = signal.removeEventListener.bind(signal);
	signal.addEventListener = ((
		type: string,
		listener: never,
		options: never,
	) => {
		held.add(listener);
		add(type as "abort", listener, options);
	}) as typeof signal.addEventListener;
	signal.removeEventListener = ((type: string, listener: never) => {
		held.delete(listener);
		remove(type as "abort", listener);
	}) as typeof signal.removeEventListener;
	return { signal, held };
}

const aborted = async (run: Promise<unknown>) => {
	const error = await run.then(
		() => undefined,
		(cause) => cause,
	);
	expect(error).toMatchObject({ name: "CallAborted" });
	expect(error.is(CallAborted)).toBe(true);
	return error;
};

describe("reading the signal (#675)", () => {
	test("this.signal is the same in every nested use case and in the ServiceScope (#675)", async () => {
		const seen: AbortSignal[] = [];
		const Probe = serviceOf<{ readonly ok: true }>("probe");
		class Inner extends useCaseOf({
			name: "Inner",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { probe: Probe },
		}) {
			override async execute() {
				seen.push(this.signal);
				return {};
			}
		}
		class Middle extends useCaseOf({
			name: "Middle",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { inner: Inner },
		}) {
			override async execute() {
				seen.push(this.signal);
				return this.dependencies.inner({});
			}
		}
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { middle: Middle },
		}) {
			override async execute() {
				await this.dependencies.middle({});
				seen.push(this.signal);
				return {};
			}
		}
		const C = commandOf({ name: "C", useCases: { outer: Outer } });
		const App = applicationOf({
			name: "probe",
			useCases: { Inner, Middle, Outer },
			commands: { C },
			provider: inMemoryProvider(),
			services: {
				probe: (scope) => {
					seen.push(scope.signal as AbortSignal);
					return { ok: true as const };
				},
			},
		});
		App.start();
		const { signal } = new AbortController();
		await App.commands.C.run("outer", {}, { signal });
		expect(seen).toHaveLength(4);
		expect(new Set(seen)).toEqual(new Set([signal]));

		for (const run of [
			() => App.commands.C.run("outer", {}),
			() => Outer.run({}),
		]) {
			seen.length = 0;
			await run();
			// Not bound by the application, `Outer.run` makes no service.
			expect(seen.length).toBeGreaterThanOrEqual(3);
			expect(new Set(seen).size).toBe(1);
			expect(seen[0]).toBeInstanceOf(AbortSignal);
			expect(seen[0]?.aborted).toBe(false);
		}
	});

	test("an operation call carries its signal (#675)", async () => {
		let seen: AbortSignal | undefined;
		class Reads extends useCaseOf({
			name: "Reads",
			blueprint: Nothing,
			response: Nothing,
		}) {
			override async execute() {
				seen = this.signal;
				return {};
			}
		}
		const C = commandOf({ name: "C", useCases: { reads: Reads } });
		const [reads] = outputOf({ name: "Api", commands: [C] }).operations;
		const { signal } = new AbortController();
		await reads?.invoke({}, { signal });
		expect(seen).toBe(signal);
	});
});

describe("a signal aborted while a use case yields (#675)", () => {
	test("between parts closes the generator, with dependencies working, and gives no more (#675)", async () => {
		reset();
		const controller = new AbortController();
		await aborted(
			Chat.run(
				"quick",
				{},
				{
					signal: controller.signal,
					onPart: (part) => {
						onPart(part);
						controller.abort();
					},
				},
			),
		);
		expect(received).toEqual([{ delta: "a" }]);
		expect(log).toEqual(["started", "finally"]);
	});

	test("while onPart waits rejects at once, whatever onPart then does (#675)", async () => {
		reset();
		const controller = new AbortController();
		const reader = Promise.withResolvers<void>();
		const run = Chat.run(
			"quick",
			{},
			{ signal: controller.signal, onPart: () => reader.promise },
		);
		await Bun.sleep(1);
		controller.abort();
		await aborted(run);
		expect(log).toEqual(["started", "finally"]);
		reader.reject(new Error("too late"));
		await Bun.sleep(1);
	});

	test("while the generator awaits what ignores it rejects at once, and closes it when that settles (#675)", async () => {
		for (const settle of ["resolve", "reject"] as const) {
			reset();
			gate = Promise.withResolvers<void>();
			const controller = new AbortController();
			const run = Chat.run("slow", {}, { signal: controller.signal, onPart });
			await Bun.sleep(1);
			controller.abort();
			await aborted(run);
			expect(log).toEqual([]);
			if (settle === "resolve") gate.resolve();
			else gate.reject(new Error("late"));
			await Bun.sleep(5);
			expect(log).toEqual(
				settle === "resolve" ? ["resumed", "finally"] : ["finally"],
			);
			expect(received).toEqual([{ delta: "a" }]);
		}
	});

	test("an abort the generator swallows still rejects the call (#675)", async () => {
		const controller = new AbortController();
		class Swallows extends useCaseOf({
			name: "Swallows",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
		}) {
			override async *execute() {
				yield { delta: "a" };
				controller.abort();
				return { text: "anyway" };
			}
		}
		const C = commandOf({ name: "C", useCases: { s: Swallows } });
		await aborted(C.run("s", {}, { signal: controller.signal }));
	});

	test("before the call nothing of it runs (#675)", async () => {
		reset();
		const signal = AbortSignal.abort("gone");
		const error = await aborted(Chat.run("quick", {}, { signal, onPart }));
		expect(error.cause).toBeDefined();
		expect(log).toEqual([]);
		expect(received).toEqual([]);
	});

	test("its listeners are removed when the call ends, over 1,000 calls (#675)", async () => {
		reset();
		const { signal, held } = counted(new AbortController());
		gate = Promise.withResolvers<void>();
		gate.resolve();
		for (let call = 0; call < 500; call++) {
			await Chat.run("quick", {}, { signal });
			await Chat.run("slow", {}, { signal, onPart });
		}
		const failing = () => {
			throw new Error("no");
		};
		await expect(
			Chat.run("quick", {}, { signal, onPart: failing }),
		).rejects.toThrow("no");
		expect(held.size).toBe(0);
	});

	test("is logged as no error, and its spans end without failing (#675)", async () => {
		reset();
		const logged = memoryLogProvider();
		const spans = memoryTracer();
		const C = commandOf({ name: "C", useCases: { quick: Quick } });
		const App = applicationOf({
			name: "quiet",
			useCases: { Note, Quick },
			commands: { C },
			provider: inMemoryProvider(),
			trace: spans,
			log: { level: "debug", providers: [logged] },
		});
		App.start();
		const [quick] = outputOf({
			name: "Api",
			commands: [App.commands.C],
		}).operations;
		const controller = new AbortController();
		await aborted(
			quick?.invoke(
				{},
				{ signal: controller.signal, onPart: () => controller.abort() },
			) as Promise<unknown>,
		);
		expect(logged.entries.filter((entry) => entry.level !== "debug")).toEqual(
			[],
		);
		const ended = spans.spans.filter((span) => /Quick|quick/.test(span.name));
		expect(ended.length).toBeGreaterThan(1);
		for (const span of ended) {
			expect(span.status).toBe("ok");
			expect(span.attributes["afora.outcome"]).toBe("aborted");
		}
	});
});

describe("what a signal does not do (#675)", () => {
	test("a use case without parts is not interrupted, and its result stands (#675)", async () => {
		const controller = new AbortController();
		class Reads extends useCaseOf({
			name: "Reads",
			blueprint: Nothing,
			response: Text,
		}) {
			override async execute() {
				controller.abort();
				await Bun.sleep(1);
				return { text: `${this.signal.aborted}` };
			}
		}
		const C = commandOf({ name: "C", useCases: { reads: Reads } });
		const { signal } = controller;
		expect(await C.run("reads", {}, { signal })).toEqual({ text: "true" });
		// Aborted before the call: it still runs, and reads it.
		expect(await C.run("reads", {}, { signal })).toEqual({ text: "true" });
	});

	test("a transaction about to commit is not cut (#675)", async () => {
		const controller = new AbortController();
		class Item extends entityOf(Text) {}
		const Items = repositoryOf({ entity: Item, actions: ["create", "count"] });
		class Adds extends useCaseOf({
			name: "Adds",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { items: Items },
		}) {
			override async execute() {
				await this.dependencies.items.create({ text: "a" });
				controller.abort();
				return {};
			}
		}
		class Counts extends useCaseOf({
			name: "Counts",
			blueprint: Nothing,
			response: blueprintOf((ctx) => ({ count: ctx.integer })),
			dependencies: { items: Items },
		}) {
			override async execute() {
				return { count: await this.dependencies.items.count() };
			}
		}
		const C = commandOf({
			name: "C",
			useCases: { adds: Adds, counts: Counts },
			transaction: true,
		});
		await C.run("adds", {}, { signal: controller.signal });
		expect(await C.run("counts", {})).toEqual({ count: 1 });
	});

	test("a job enqueued by a call gets no signal of it (#675)", async () => {
		let seen: AbortSignal | undefined;
		const controller = new AbortController();
		class Later extends useCaseOf({
			name: "Later",
			blueprint: Nothing,
			response: Nothing,
		}) {
			override async execute() {
				seen = this.signal;
				return {};
			}
		}
		class Asks extends useCaseOf({
			name: "Asks",
			blueprint: Nothing,
			response: Nothing,
			dependencies: { later: jobOf("later", Later) },
		}) {
			override async execute() {
				await this.dependencies.later.enqueue({});
				return {};
			}
		}
		const Deliveries = deliveriesOf();
		const C = commandOf({ name: "C", useCases: { asks: Asks } });
		const App = applicationOf({
			name: "jobs",
			provider: inMemoryProvider(),
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Later },
			commands: { C },
			delivery: { repository: Deliveries },
			jobs: { later: { run: Later } },
		});
		App.start();
		await App.commands.C.run("asks", {}, { signal: controller.signal });
		await App.deliveries.drain();
		expect(seen).toBeInstanceOf(AbortSignal);
		expect(seen).not.toBe(controller.signal);
	});
});
