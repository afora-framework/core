import { afterEach, describe, expect, test } from "bun:test";
import { chosenStatusOf, statusOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EntityEvent,
	entityOf,
	eventOf,
	InvalidUseCaseDeclaration,
	inMemoryProvider,
	type MemorySpan,
	memoryTracer,
	outputOf,
	resetApplication,
	useCaseOf,
	withStatus,
} from "../../index";
import { raisedOf } from "../output/status";

afterEach(() => resetApplication());

const Nothing = blueprintOf(() => ({}));
const Text = blueprintOf((ctx) => ({ text: ctx.string }));
const Delta = blueprintOf((ctx) => ({ delta: ctx.text }));

class Double extends useCaseOf({
	name: "Double",
	blueprint: Text,
	response: Text,
}) {
	override async execute() {
		return { text: this.input.text + this.input.text };
	}
}

/** What happened, in order. */
const log: string[] = [];

class Ask extends useCaseOf({
	name: "Ask",
	blueprint: Nothing,
	response: Text,
	parts: Delta,
	dependencies: { double: Double },
}) {
	override async *execute({ double = this.dependencies.double } = {}) {
		try {
			log.push("one");
			yield { delta: "  one  " };
			log.push("two");
			yield { delta: (await double({ text: "two" })).text };
			return { text: "done" };
		} finally {
			log.push(`finally ${(await double({ text: "f" })).text}`);
		}
	}
}

const Chat = commandOf({ name: "Chat", useCases: { ask: Ask } });

const received: unknown[] = [];
const onPart = (part: unknown) => {
	received.push(part);
};
const reset = () => {
	log.length = 0;
	received.length = 0;
};

describe("a use case that yields (#675)", () => {
	test("each part passes its blueprint, with its transforms, before onPart sees it (#675)", async () => {
		reset();
		expect(await Chat.run("ask", {}, { onPart })).toEqual({ text: "done" });
		expect(received).toEqual([{ delta: "one" }, { delta: "twotwo" }]);
		expect(Object.isFrozen(received[0])).toBe(true);
		expect(log).toEqual(["one", "two", "finally ff"]);
	});

	test("without onPart the parts are dropped and the value is given (#675)", async () => {
		reset();
		expect(await Chat.run("ask", {})).toEqual({ text: "done" });
		expect(await Ask.run({})).toEqual({ text: "done" } as never);
		expect(await Chat.execute("ask", {})).toEqual({
			value: { text: "done" },
			events: [],
		});
		expect(received).toEqual([]);
	});

	test("onPart is awaited before the next part is asked for (#675)", async () => {
		reset();
		await Chat.run(
			"ask",
			{},
			{
				onPart: async () => {
					log.push("taking");
					await Bun.sleep(5);
					log.push("taken");
				},
			},
		);
		expect(log).toEqual([
			"one",
			"taking",
			"taken",
			"two",
			"taking",
			"taken",
			"finally ff",
		]);
	});

	test.each([
		["an Error", new Error("the reader left")],
		["a value that is no Error", "gone"],
	])(
		"onPart throwing %s closes the generator and rejects with it (#675)",
		async (_, thrown) => {
			reset();
			const run = Chat.run(
				"ask",
				{},
				{
					onPart: () => {
						throw thrown;
					},
				},
			);
			expect(await run.catch((error: unknown) => error)).toBe(thrown);
			expect(log).toEqual(["one", "finally ff"]);
		},
	);

	test("an invalid part rejects, closes the generator and never reaches onPart (#675)", async () => {
		reset();
		class Bad extends useCaseOf({
			name: "Bad",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
		}) {
			override async *execute() {
				try {
					yield { delta: "ok" };
					yield { delta: 2 as unknown as string };
					log.push("went on");
					return { text: "done" };
				} finally {
					log.push("finally");
				}
			}
		}
		const Bads = commandOf({ name: "Bads", useCases: { bad: Bad } });
		for (const options of [{ onPart }, {}]) {
			log.length = 0;
			await expect(Bads.run("bad", {}, options)).rejects.toMatchObject({
				name: "InvalidUseCasePart",
				message: expect.stringContaining('Invalid UseCase part: "delta"'),
			});
			expect(log).toEqual(["finally"]);
		}
		expect(received).toEqual([{ delta: "ok" }]);
		const error = await Bads.run("bad", {}).catch((cause) => cause);
		expect(statusOf(error)).toBe(500);
		expect(raisedOf(error).details).toMatchObject({
			issues: [{ path: ["delta"] }],
		});
	});

	test("what the generator throws is passed up as from execute, its finally run (#675)", async () => {
		reset();
		class Fails extends useCaseOf({
			name: "Fails",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
			dependencies: { double: Double },
		}) {
			override async *execute() {
				const broke: boolean = true;
				try {
					yield { delta: "a" };
					if (broke) throw new Error("broke");
					return { text: "never" };
				} finally {
					log.push((await this.dependencies.double({ text: "x" })).text);
				}
			}
		}
		class Plainly extends useCaseOf({
			name: "Fails",
			blueprint: Nothing,
			response: Text,
		}) {
			override async execute(): Promise<{ text: string }> {
				throw new Error("broke");
			}
		}
		const failed = async (UseCase: typeof Fails | typeof Plainly) => {
			const error = await commandOf({
				name: "C",
				useCases: { fails: UseCase },
			})
				.run("fails", {})
				.catch((cause) => cause);
			return { name: error.name, message: error.message, trace: error.trace };
		};
		expect(await failed(Fails)).toEqual(await failed(Plainly));
		expect(log).toEqual(["xx"]);
	});

	test("the value returned is checked as the response (#675)", async () => {
		class Wrong extends useCaseOf({
			name: "Wrong",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
		}) {
			override async *execute() {
				yield { delta: "a" };
				return { text: 1 as unknown as string };
			}
		}
		await expect(Wrong.run({})).rejects.toMatchObject({
			name: "InvalidUseCaseResponse",
		});
	});

	test("an execute that returns a promise works with parts (#675)", async () => {
		reset();
		class AtOnce extends useCaseOf({
			name: "AtOnce",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
		}) {
			override async execute() {
				return { text: "now" };
			}
		}
		const C = commandOf({ name: "C", useCases: { now: AtOnce } });
		expect(await C.run("now", {}, { onPart })).toEqual({ text: "now" });
		expect(received).toEqual([]);
	});

	test("a generator a method hands back is iterated too (#675)", async () => {
		reset();
		class Handed extends useCaseOf({
			name: "Handed",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
		}) {
			override execute() {
				return this.stream();
			}
			private async *stream() {
				yield { delta: "h" };
				return { text: "handed" };
			}
		}
		const C = commandOf({ name: "C", useCases: { handed: Handed } });
		expect(await C.run("handed", {}, { onPart })).toEqual({ text: "handed" });
		expect(received).toEqual([{ delta: "h" }]);
	});

	test("a dependency's parts are checked and dropped, and its value given (#675)", async () => {
		reset();
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
			dependencies: { ask: Ask },
		}) {
			override async *execute() {
				const { text } = await this.dependencies.ask({});
				yield { delta: "outer" };
				return { text };
			}
		}
		const C = commandOf({ name: "C", useCases: { outer: Outer } });
		expect(await C.run("outer", {}, { onPart })).toEqual({ text: "done" });
		expect(received).toEqual([{ delta: "outer" }]);
		expect(log).toContain("finally ff");
	});

	test.each([
		["its value", "given"],
		["a generator", "streamed"],
	])(
		"an override of a dependency that gives %s sends no part (#675)",
		async (kind, text) => {
			reset();
			class Outer extends useCaseOf({
				name: "Outer",
				blueprint: Nothing,
				response: Text,
				dependencies: { ask: Ask },
			}) {
				override async execute() {
					return this.dependencies.ask({});
				}
			}
			const fake =
				kind === "a generator"
					? async function* () {
							yield { delta: "fake" };
							return { text };
						}
					: async () => ({ text });
			const C = commandOf({ name: "C", useCases: { outer: Outer } });
			expect(
				await C.run("outer", {}, { onPart, replace: [[Ask, fake as never]] }),
			).toEqual({ text });
			expect(
				await Outer.run({}, { dependencies: { ask: fake as never } }),
			).toEqual({ text });
			expect(received).toEqual([]);
		},
	);

	test("the events of an entity in a part are collected once (#675)", async () => {
		const Named = blueprintOf((ctx) => ({ name: ctx.string }));
		class Note extends entityOf(Named, { onCreate: () => Written }) {}
		const Written: ReturnType<typeof eventOf> = eventOf(
			"written",
			Note,
			async () => {},
		);
		const Holding = blueprintOf(() => ({ note: Note }));
		class Writes extends useCaseOf({
			name: "Writes",
			blueprint: Nothing,
			response: Holding,
			parts: Holding,
		}) {
			override async *execute() {
				const note = new Note({ name: "a" });
				yield { note };
				yield { note };
				yield { note: new Note({ name: "only a part" }) };
				return { note };
			}
		}
		const C = commandOf({ name: "C", useCases: { writes: Writes } });
		for (const options of [{}, { onPart: () => {} }]) {
			const { events } = await C.execute("writes", {});
			expect(events.map((event: EntityEvent) => event.name)).toEqual([
				"written",
				"written",
			]);
			await C.run("writes", {}, options);
		}
	});

	test("withStatus, logs and the span are as without parts (#675)", async () => {
		reset();
		const spans = memoryTracer();
		const logged: string[] = [];
		class Teapot extends useCaseOf({
			name: "Teapot",
			blueprint: Nothing,
			response: Text,
			parts: Delta,
			dependencies: { double: Double },
			route: { method: "post", path: "/tea", statuses: [503] },
		}) {
			override async *execute() {
				yield { delta: "a" };
				return withStatus(503, await this.dependencies.double({ text: "t" }));
			}
		}
		const Tea = commandOf({ name: "Tea", useCases: { pot: Teapot } });
		applicationOf({
			name: "tea",
			useCases: { Double, Teapot },
			commands: { Tea },
			provider: inMemoryProvider(),
			trace: spans,
			log: {
				level: "debug",
				providers: [
					{
						write: (entry) => {
							logged.push(entry.event);
						},
					},
				],
			},
		}).start();
		const [pot] = outputOf({ name: "Api", commands: [Tea] }).operations;
		const value = await pot?.invoke({}, { onPart });
		expect(chosenStatusOf(value)).toBe(503);
		expect(received).toEqual([{ delta: "a" }]);
		expect(logged).toContain("use-case");
		const named = (name: string) =>
			spans.spans.find((span) => span.name === name);
		expect(named("use-case Double")?.parent).toBe(
			named("use-case Teapot") as MemorySpan,
		);
	});

	test.each([
		["without", {}],
		["with", { parts: Delta }],
	])("a sync generator is refused %s parts (#675)", async (_, settings) => {
		class Sync extends useCaseOf({
			name: "Sync",
			blueprint: Nothing,
			response: Text,
			...settings,
		}) {
			// @ts-expect-error execute is async
			// biome-ignore lint/correctness/useYield: refused before it runs
			override *execute() {
				return { text: "a" };
			}
		}
		expect(() => new Sync({})).toThrow(InvalidUseCaseDeclaration);
		expect(() => new Sync({})).toThrow("async *execute()");
	});

	test.each([
		["without", {}],
		["with", { parts: Delta }],
	])(
		"a sync generator handed back %s parts is an invalid response (#675)",
		async (_, settings) => {
			function* stream() {
				yield 1;
			}
			class Returns extends useCaseOf({
				name: "Returns",
				blueprint: Nothing,
				response: blueprintOf((ctx) => ({ text: ctx.optional.string })),
				...settings,
			}) {
				override async execute() {
					return stream() as never;
				}
			}
			await expect(Returns.run({})).rejects.toMatchObject({
				name: "InvalidUseCaseResponse",
			});
		},
	);

	test("a use case without parts takes no step for them (#675)", async () => {
		const settings = { name: "T", blueprint: Nothing, response: Nothing };
		class Plain extends useCaseOf(settings) {
			override async execute() {
				return {};
			}
		}
		class Declared extends useCaseOf({ ...settings, parts: Delta }) {
			override async execute() {
				return {};
			}
		}
		const ticks = async (run: () => Promise<unknown>) => {
			let count = 0;
			let settled = false;
			const done = run().then(() => {
				settled = true;
			});
			while (!settled) {
				count++;
				await null;
			}
			await done;
			return count;
		};
		// Both as before parts existed: no await was added around `execute`.
		expect(await ticks(() => Plain.run({}))).toBeLessThanOrEqual(
			await ticks(() => Declared.run({})),
		);
	});
});

describe("steps over a use case with parts (#675)", () => {
	test("get its value, and onPart is not called for it (#675)", async () => {
		reset();
		class Steps extends useCaseOf({
			name: "Steps",
			blueprint: Nothing,
			response: Text,
			dependencies: { ask: Ask },
			steps: [{ call: "ask", input: {}, as: "answer" }, { return: "$answer" }],
		}) {}
		const C = commandOf({ name: "C", useCases: { steps: Steps } });
		expect(await C.run("steps", {}, { onPart })).toEqual({ text: "done" });
		expect(received).toEqual([]);
		expect(log).toContain("finally ff");
	});
});
