import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	InvalidCommandDeclaration,
	InvalidUseCaseDeclaration,
	inMemoryProvider,
	listOf,
	outputOf,
	Route,
	useCaseOf,
} from "../../index";
import { checkedUseCase } from "../application/checked";

const Question = blueprintOf((ctx) => ({ question: ctx.string }));
const Answer = blueprintOf((ctx) => ({ text: ctx.string }));
const Delta = blueprintOf((ctx) => ({ delta: ctx.string }));

class Ask extends useCaseOf({
	name: "Ask",
	blueprint: Question,
	response: Answer,
	parts: Delta,
}) {
	override async *execute() {
		yield { delta: "a" };
		return { text: "a" };
	}
}

/** Declares `parts` and answers at once. */
class AskAtOnce extends useCaseOf({
	name: "AskAtOnce",
	blueprint: Question,
	response: Answer,
	parts: Delta,
}) {
	override async execute() {
		return { text: "a" };
	}
}

class Plain extends useCaseOf({
	name: "Plain",
	blueprint: Question,
	response: Answer,
}) {
	override async execute() {
		return { text: this.input.question };
	}
}

const base = { name: "Bad", blueprint: Question, response: Answer };

describe("the declaration of parts (#675)", () => {
	test("the class holds its parts, and undefined without them (#675)", () => {
		expect(Ask.parts).toBe(Delta);
		expect(AskAtOnce.parts).toBe(Delta);
		expect(Plain.parts).toBeUndefined();
	});

	test.each([
		["a list", { parts: listOf(Delta) }, "object blueprint"],
		["not a blueprint", { parts: {} }, "object blueprint"],
		["steps", { parts: Delta, steps: [] }, "steps"],
		["idempotent", { parts: Delta, idempotent: true }, "idempotent"],
		[
			"live",
			{
				parts: Delta,
				live: { topics: ["answers"] },
				route: { method: "get", path: "/ask" },
			},
			"live",
		],
		[
			"a route that sets cookies",
			{
				parts: Delta,
				route: {
					method: "post",
					path: "/ask",
					setCookie: { text: { name: "t" } },
				},
			},
			"setCookie",
		],
	])("parts with %s is refused (#675)", (_, settings, reason) => {
		const declare = () => useCaseOf({ ...base, ...settings } as never);
		expect(declare).toThrow(InvalidUseCaseDeclaration);
		expect(declare).toThrow(reason);
	});

	test("@Route cannot add cookies to a use case with parts (#675)", () => {
		const decorate = () => {
			@Route("POST", "/ask", { setCookie: { text: { name: "t" } } })
			class Cookie extends useCaseOf({ ...base, parts: Delta }) {
				override async execute() {
					return { text: "a" };
				}
			}
			return Cookie;
		};
		expect(decorate).toThrow(InvalidUseCaseDeclaration);
		expect(decorate).toThrow("setCookie");
	});

	test("a generator without parts is refused before it runs (#675)", async () => {
		class Yields extends useCaseOf(base) {
			// @ts-expect-error a generator needs parts
			override async *execute() {
				yield { delta: "a" };
				return { text: "a" };
			}
		}
		expect(() => new Yields({ question: "q" })).toThrow(
			InvalidUseCaseDeclaration,
		);
		await expect(Yields.run({ question: "q" })).rejects.toThrow("parts");
	});

	test("a generator returned by a plain function without parts is an invalid response (#675)", async () => {
		async function* stream() {
			yield 1;
		}
		class Returns extends useCaseOf({
			name: "Returns",
			blueprint: Question,
			response: blueprintOf((ctx) => ({ text: ctx.optional.string })),
		}) {
			override async execute() {
				return stream() as never;
			}
		}
		await expect(Returns.run({ question: "q" })).rejects.toMatchObject({
			name: "InvalidUseCaseResponse",
		});
	});

	test("an ordinary execute stays valid with parts (#675)", async () => {
		expect(await AskAtOnce.run({ question: "q" })).toEqual({ text: "a" });
	});
});

describe("parts and transactions (#675)", () => {
	class Through extends useCaseOf({
		name: "Through",
		blueprint: Question,
		response: Answer,
		dependencies: { ask: Ask },
	}) {
		override async execute() {
			return { text: "a" };
		}
	}
	class Far extends useCaseOf({
		name: "Far",
		blueprint: Question,
		response: Answer,
		dependencies: { through: Through },
	}) {
		override async execute() {
			return { text: "a" };
		}
	}

	test.each([
		["directly", { ask: Ask }],
		["through a dependency", { ask: Through }],
		["through two dependencies", { plain: Plain, ask: Far }],
	])("transaction: true refuses parts held %s (#675)", (_, useCases) => {
		const declare = () =>
			commandOf({ name: "Chat", useCases, transaction: true });
		expect(declare).toThrow(InvalidCommandDeclaration);
		expect(declare).toThrow("Ask answers in parts");
	});

	test("parts are accepted without a transaction, and a transaction without parts (#675)", () => {
		expect(() =>
			commandOf({ name: "Chat", useCases: { ask: Far } }),
		).not.toThrow();
		expect(() =>
			commandOf({
				name: "Chat",
				useCases: { ask: Plain },
				transaction: true,
			}),
		).not.toThrow();
	});
});

describe("what tells the parts (#675)", () => {
	const Chat = commandOf({
		name: "Chat",
		useCases: { ask: Ask, plain: Plain },
	});

	test("a class written for a spec keeps its parts (#675)", () => {
		expect(() => checkedUseCase(AskAtOnce, Ask)).not.toThrow();
		expect(() => checkedUseCase(Plain, AskAtOnce)).toThrow("parts");
	});

	test("the operation descriptor holds the blueprint of the parts (#675)", () => {
		const [ask, plain] = outputOf({ name: "Api", commands: [Chat] }).operations;
		expect(ask?.parts).toBe(Delta);
		expect(plain && "parts" in plain).toBe(false);
	});

	test("describe() shows the parts (#675)", () => {
		const App = applicationOf({
			name: "App",
			provider: inMemoryProvider(),
			blueprints: { Delta },
			useCases: { Ask, Plain },
		});
		const described = App.describe().useCases;
		expect(described.Ask?.parts).toEqual({
			delta: expect.objectContaining({ kind: "property" }),
		});
		expect(described.Ask?.refs).toEqual({ parts: "Delta" });
		expect(described.Plain && "parts" in described.Plain).toBe(false);
	});
});

describe("the types of parts (#675)", () => {
	test("what a generator may yield and return (#675)", () => {
		class WrongPart extends useCaseOf({ ...base, parts: Delta }) {
			// @ts-expect-error the part must match the blueprint of parts
			override async *execute() {
				yield { delta: 1 };
				return { text: "a" };
			}
		}
		class WrongValue extends useCaseOf({ ...base, parts: Delta }) {
			// @ts-expect-error the value returned must match the response
			override async *execute() {
				yield { delta: "a" };
				return { text: 1 };
			}
		}
		expect([WrongPart, WrongValue]).toHaveLength(2);
		const ask = () => Ask.run({ question: "q" });
		expectTypeOf(ask).returns.resolves.toEqualTypeOf<{ text: string }>();
		expectTypeOf(Plain.parts).toEqualTypeOf<undefined>();
		expectTypeOf<InstanceType<typeof Plain>["execute"]>().returns.toEqualTypeOf<
			Promise<{ text: string }>
		>();
	});

	test("execute is still abstract with parts (#675)", () => {
		// @ts-expect-error execute is abstract
		class Missing extends useCaseOf({ ...base, parts: Delta }) {}
		expect(Missing.parts).toBe(Delta);
	});
});
