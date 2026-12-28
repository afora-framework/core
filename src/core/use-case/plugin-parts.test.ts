import { describe, expect, test } from "bun:test";
import { formulaOf, useCaseOriginOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	useCasePluginOf,
} from "../../index";
import { isAsMade } from "./plugin";

class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
const Notes = repositoryOf({
	entity: Note,
	provider: inMemoryProvider(),
	actions: ["create", "findById"],
});

const Delta = blueprintOf((ctx) => ({ text: ctx.string }));
const Total = blueprintOf((ctx) => ({ total: ctx.integer }));
const Words = blueprintOf((ctx) => ({ words: ctx.string }));

/** What the last execution of `speak` was given. */
const seen: { signal?: AbortSignal; context?: unknown; repository?: unknown } =
	{};

const speak = useCasePluginOf("speak", {
	compile: (target) => ({
		name: `Speak${target.entityName}`,
		blueprint: Words,
		response: Total,
		context: blueprintOf((ctx) => ({ userId: ctx.string })),
		dependencies: { repository: target.repository },
		parts: Delta,
		async *stream(input, { dependencies, context, signal }) {
			Object.assign(seen, {
				signal,
				context,
				repository: dependencies.repository,
			});
			const words = (input as { words: string }).words.split(" ");
			for (const text of words) yield { text };
			return { total: words.length };
		},
	}),
});

const Speak = speak.make(Notes);
// The maker of this plugin types no context, which `command.run` asks for.
// biome-ignore lint/suspicious/noExplicitAny: see above
const Talk = commandOf({ name: "Talk", useCases: { speak: Speak } }) as any;

async function said(words: string, signal?: AbortSignal) {
	const heard: unknown[] = [];
	const answer = await Talk.run(
		"speak",
		{ words },
		{
			context: { userId: "ana" },
			onPart: (part: unknown) => {
				heard.push(part);
			},
			...(signal === undefined ? {} : { signal }),
		},
	);
	return { heard, answer };
}

function thrown(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("Expected it to throw");
}

const compiled = {
	name: "Bad",
	blueprint: Words,
	response: Total,
};
const make = (more: object) =>
	useCasePluginOf("bad", {
		compile: () => ({ ...compiled, ...more }) as never,
	}).make(Notes);

describe("a use case plugin that compiles to a generator", () => {
	test("yields its parts and returns its response, with the input, context, dependencies and signal (#676)", async () => {
		const abort = new AbortController();
		const { heard, answer } = await said("a b", abort.signal);
		expect(heard).toEqual([{ text: "a" }, { text: "b" }]);
		expect(answer as unknown).toEqual({ total: 2 });
		expect(seen.context).toEqual({ userId: "ana" });
		expect(seen.signal).toBe(abort.signal);
		expect(seen.repository).toBeDefined();
		expect(Speak.parts).toBe(Delta);
	});

	test("refuses both steps and stream, neither, and a stream that is not an async generator (#676)", () => {
		// biome-ignore lint/correctness/useYield: it is refused before it runs
		const stream = async function* () {};

		const steps = [{ return: { total: 1 } }];
		for (const more of [{ steps, parts: Delta, stream }, {}]) {
			expect(thrown(() => make(more))).toContain("either steps or");
		}
		expect(
			thrown(() => make({ parts: Delta, stream: async () => 1 })),
		).toContain("async generator");
		expect(thrown(() => make({ stream }))).toContain("parts");
		expect(thrown(() => make({ parts: Delta, steps }))).toContain("parts");
	});

	test("is still what the plugin made in a class that extends it, not in one that writes its execute (#676)", () => {
		class Bound extends Speak {}
		class Mine extends Speak {
			// biome-ignore lint/correctness/useYield: it says nothing while it runs
			override async *execute() {
				return { total: 0 };
			}
		}
		expect(isAsMade(Speak)).toBe(true);
		expect(isAsMade(Bound)).toBe(true);
		expect(isAsMade(Mine)).toBe(false);
		expect(useCaseOriginOf(Mine)?.plugin).toBe(speak);
		expect(speak.make(Notes)).toBe(Speak);
	});

	test("describe() says its parts and the plugin that made it (#676)", () => {
		const app = applicationOf({
			name: "talk",
			provider: inMemoryProvider(),
			entities: { Note },
			repositories: { Notes },
			useCases: { SpeakNote: Speak },
			commands: { Talk },
		});
		const { SpeakNote } = app.describe().useCases;
		expect(SpeakNote?.implementation).toEqual({ kind: "opaque" });
		expect(Object.keys(SpeakNote?.parts ?? {})).toEqual(["text"]);
		expect(SpeakNote?.generic).toMatchObject({
			name: "speak",
			version: "1.0.0",
			repository: "Notes",
		});
	});

	test("a formula has it as a use case, and nothing runs before or after it (#676)", () => {
		const talking = formulaOf("talking", {
			useCases: {
				speak: {
					plugin: speak,
					route: { method: "post", path: "/{id}/speak" },
					access: { public: true },
				},
			},
		});
		const resource = (entry: object) => {
			class Talked extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Talked", formulas: [{ use: talking, ...entry }] },
			) {}
			const Talkeds = repositoryOf({
				entity: Talked,
				actions: ["create", "findById"],
			});
			return commandOf({
				name: "Desk",
				useCases: resourceOf(Talkeds, {
					path: "/talked",
					actions: ["create"],
				}),
			});
		};
		const { speak: given } = resource({}).useCases as Record<string, unknown>;
		expect(useCaseOriginOf(given)?.formula).toMatchObject({
			formula: "talking",
			useCase: "speak",
		});
		for (const when of ["before", "after"]) {
			expect(thrown(() => resource({ [when]: { speak: () => {} } }))).toContain(
				"answers in parts",
			);
		}
	});
});
