import { describe, expect, test } from "bun:test";
import { applicationOf, blueprintOf, useCaseOf } from "../../../index";
import { evaluateExpression } from "./expression";
import { followPath, resolveValue } from "./references";
import {
	Empty,
	InvalidCredentials,
	invalidStep,
	RUNNERS,
	sample,
	seedUser,
	UserAlreadyExists,
	usersRepository,
} from "./steps.fixtures";
import type { StepExpression } from "./types/expression.interface";

const published = { eq: ["$entry.status", "published"] } as const;

describe.each(RUNNERS)("ensure of an expression, on %s", (_, { stepsCase }) => {
	const ensuring = (ensure: unknown, extra: object = {}) =>
		stepsCase({
			errors: [InvalidCredentials],
			steps: [
				{
					run: "entry",
					fn: () => ({ status: "published", tags: ["a"], title: undefined }),
					as: "entry",
				},
				{ ensure, error: InvalidCredentials, ...extra },
				{ return: {} },
			],
		});
	const outcome = async (ensure: unknown) => {
		try {
			await new (ensuring(ensure))(sample).execute();
			return "passed";
		} catch (error) {
			return (error as { name: string }).name;
		}
	};

	test("passes when it is true, and throws the error of the step otherwise (#358)", async () => {
		expect(await outcome({ and: [published, { not: "$entry.locked" }] })).toBe(
			"passed",
		);
		expect(await outcome({ and: [published, "$entry.locked"] })).toBe(
			"InvalidCredentials",
		);
		// Only `true` holds: a value that is there is not enough.
		expect(await outcome({ coalesce: ["$entry.title", "yes"] })).toBe(
			"InvalidCredentials",
		);
		expect(await outcome({ coalesce: ["$entry.title", true] })).toBe("passed");
	});

	test("reads the input and what the steps bound (#358)", async () => {
		expect(
			await outcome({
				or: [
					{ in: ["$input.name", ["Bia", "Ana"]] },
					{ gt: ["$input.name", "Z"] },
				],
			}),
		).toBe("passed");
		expect(await outcome({ in: ["b", "$entry.tags"] })).toBe(
			"InvalidCredentials",
		);
	});

	test("never throws: a missing path and mixed types give false (#358)", async () => {
		for (const ensure of [
			{ lt: ["$entry.nope.deeper", 1] },
			{ gte: ["$entry.status", 1] },
			{ in: ["a", "$entry.status"] },
		]) {
			expect(await outcome(ensure)).toBe("InvalidCredentials");
		}
	});

	test("an unknown reference is refused when declared, with its pointer (#358)", () => {
		expect(
			invalidStep(() =>
				ensuring({ and: [published, { eq: [1, "$entri.status"] }] }),
			),
		).toEqual({
			index: 1,
			code: "unbound_reference",
			pointer: "/ensure/and/1/eq/1",
			reason:
				'"$entri.status" uses "entri", which no earlier step binds. At /ensure/and/1/eq/1.',
		} as never);
		expect(invalidStep(() => ensuring({ not: "$input.nope" }))).toMatchObject({
			code: "unknown_key",
			pointer: "/ensure/not",
		} as never);
	});

	test("a tree that is not an expression is refused when declared (#358)", () => {
		expect(
			invalidStep(() => ensuring({ or: [{ equals: [1, 1] }] })),
		).toMatchObject({
			index: 1,
			code: "invalid_expression",
			pointer: "/ensure/or/0",
		} as never);
		for (const extra of [{ value: 1 }, { other: 1 }]) {
			expect(invalidStep(() => ensuring(published, extra)).code).toBe(
				"invalid_step",
			);
		}
	});
});

test("describe() gives the expression as data (#358)", () => {
	const ensure: StepExpression = {
		and: [{ exists: "$input.name" }, { ne: ["$input.name", { literal: "$" }] }],
	};
	const Check = useCaseOf({
		name: "Check",
		blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
		response: Empty,
		errors: [InvalidCredentials],
		steps: [{ ensure, error: InvalidCredentials }, { return: {} }],
	});
	const described = applicationOf({
		name: "checks",
		exceptions: { InvalidCredentials },
		useCases: { Check },
	}).describe();
	expect(described.useCases.Check?.implementation).toEqual({
		kind: "steps",
		steps: [{ ensure, error: "InvalidCredentials" }, { return: {} }],
	});
});

test("strictSteps types the operands (#358)", async () => {
	const Users = usersRepository();
	const base = {
		blueprint: blueprintOf((ctx) => ({
			name: ctx.string,
			age: ctx.integer,
			tags: ctx.list.string,
		})),
		response: blueprintOf((ctx) => ({ name: ctx.string })),
		dependencies: { users: Users },
		errors: [UserAlreadyExists],
		strictSteps: true,
	} as const;
	class Right extends useCaseOf({
		...base,
		name: "Right",
		steps: [
			{ find: "users.findByEmail", args: ["ana@example.com"], as: "found" },
			{ ensure: { exists: "$found" }, error: UserAlreadyExists },
			{
				ensure: {
					and: [
						{ in: ["$input.name", ["Ana", "$found.name"]] },
						{ gte: ["$input.age", 18] },
						{ not: { in: ["blocked", "$input.tags"] } },
						{ eq: [{ coalesce: ["$found.name", "x"] }, { literal: "Ana" }] },
					],
				},
				error: UserAlreadyExists,
				details: { email: "$found.email" },
			},
			// `exists` alone says that the value is there for the steps after.
			{ return: { name: "$found.name" } },
		],
	}) {}
	await seedUser(Users);
	const { name } = await Right.run({ name: "Ana", age: 20, tags: [] });
	expect(name).toBe("Ana");

	// Declared, not called: the runtime would refuse some of them too.
	const wrong = () => [
		useCaseOf({
			...base,
			name: "Unknown",
			steps: [
				{
					ensure: {
						and: [
							{ gt: ["$input.age", 1] },
							// @ts-expect-error: no such key in the input
							{ eq: ["$input.nme", "Ana"] },
						],
					},
					error: UserAlreadyExists,
				},
				{ return: { name: "$input.name" } },
			],
		}),
		useCaseOf({
			...base,
			name: "NoOrder",
			steps: [
				{
					// @ts-expect-error: a list has no order
					ensure: { lt: ["$input.tags", 3] },
					error: UserAlreadyExists,
				},
				{ return: { name: "$input.name" } },
			],
		}),
	];
	expect(typeof wrong).toBe("function");
});

describe("the value of an expression", () => {
	const over = (names: Record<string, unknown>, expression: StepExpression) =>
		evaluateExpression(expression, (raw) =>
			resolveValue(raw, ({ root, path }) => followPath(names[root], path)),
		);

	test("eq compares a pair that is shared once (#358)", () => {
		const shared = (leaf: unknown) => {
			let value: unknown = [leaf];
			for (let level = 0; level < 60; level++) value = { a: value, b: value };
			return value;
		};
		const names = { a: shared(1), b: shared(1), c: shared(2) };
		// Without it, 2 to the 60th comparisons.
		expect(over(names, { eq: ["$a", "$b"] })).toBe(true);
		expect(over(names, { eq: ["$a", "$c"] })).toBe(false);
	});

	test("eq of data that holds itself ends (#358)", () => {
		const loop = () => {
			const value: Record<string, unknown> = {};
			value.self = value;
			value.again = value;
			return value;
		};
		const names = { a: loop(), b: loop() };
		expect(over(names, { eq: ["$a", "$a"] })).toBe(true);
		expect(over(names, { eq: ["$a", "$b"] })).toBe(false);
	});

	test("the error of a getter is not hidden (#358)", () => {
		const a = {
			get total() {
				throw new RangeError("No total.");
			},
		};
		expect(() => over({ a }, { exists: "$a.total" })).toThrow(RangeError);
	});
});
