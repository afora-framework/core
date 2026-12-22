import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	useCaseOf,
	withRuntime,
} from "../../../index";
import { manualClock } from "../../../testing";
import {
	InvalidCredentials,
	invalidStep,
	RUNNERS,
	sample,
	seedUser,
	User,
	usersRepository,
} from "./steps.fixtures";

const START = "2026-12-22T10:00:00.000Z";

describe.each(RUNNERS)("computed values, on %s", (_, { stepsCase }) => {
	/** What a `return` of `value` gives, over a bound `entry`. */
	const given = async (value: unknown) => {
		const seen: unknown[] = [];
		const Case = stepsCase({
			steps: [
				{
					run: "entry",
					fn: () => ({ id: "e1", version: 3, title: null, paid: true }),
					as: "entry",
				},
				{
					run: "see",
					fn: (value: unknown) => {
						seen.push(value);
					},
					args: [value],
				},
				{ return: {} },
			],
		});
		await new Case(sample).execute();
		return seen[0];
	};

	test("$now is the time of the clock, one text for the whole call (#609)", async () => {
		const clock = manualClock(new Date(START));
		const seen: unknown[] = [];
		const see = (at: unknown) => {
			seen.push(at);
			clock.advance(60_000);
		};
		const Case = stepsCase({
			steps: [
				{ run: "first", fn: see, args: ["$now"] },
				{ run: "list", fn: () => [1, 2], as: "list" },
				{
					each: "$list",
					item: "one",
					steps: [
						{
							run: "inEach",
							fn: see,
							args: [{ expr: { coalesce: ["$now"] } }],
						},
					],
				},
				{
					cases: "$list",
					present: [{ run: "inCase", fn: see, args: ["$now"] }],
				},
				{ return: {} },
			],
		});
		await withRuntime({ clock: clock.now }, () => new Case(sample).execute());
		expect(seen).toEqual([START, START, START, START]);
		// The next call has its own time.
		await withRuntime({ clock: clock.now }, () => new Case(sample).execute());
		expect(seen[4]).toBe("2026-12-22T10:04:00.000Z");
	});

	test("an expression is a value wherever a step takes one (#609)", async () => {
		expect(await given({ expr: { coalesce: ["$entry.title", "none"] } })).toBe(
			"none",
		);
		expect(await given({ expr: { not: "$entry.paid" } })).toBe(false);
		expect(
			await given({
				id: { expr: { concat: ["$entry.id", ":", "$entry.version"] } },
				all: ["$entry.id", { expr: { eq: ["$entry.version", 3] } }],
			}),
		).toEqual({ id: "e1:3", all: ["e1", true] });
		// Never a text with a missing part.
		expect(
			await given({ expr: { concat: ["$entry.id", ":", "$entry.title"] } }),
		).toBeUndefined();
	});

	test("it writes, compares and gives details (#609)", async () => {
		const Users = usersRepository();
		await seedUser(Users);
		const Case = stepsCase({
			blueprint: blueprintOf((ctx) => ({
				email: ctx.email,
				name: ctx.optional.string,
			})),
			dependencies: { users: Users },
			errors: [InvalidCredentials],
			response: blueprintOf(() => ({ user: User })),
			steps: [
				{ find: "users.findByEmail", args: ["$input.email"], as: "user" },
				{
					change: "$user",
					key: "name",
					value: { expr: { coalesce: ["$input.name", "Nameless"] } },
				},
				{
					ensure: "equals",
					value: "$user.name",
					other: { expr: { concat: ["Name", "less"] } },
					error: InvalidCredentials,
					details: { at: "$now", name: { expr: { exists: "$input.name" } } },
				},
				{ update: "users", value: "$user", as: "saved" },
				{ return: { user: "$saved" } },
			],
		});
		const { user } = (await new Case({ email: sample.email }).execute()) as {
			user: User;
		};
		expect(user.name).toBe("Nameless");
		const error = await withRuntime({ clock: () => Date.parse(START) }, () =>
			new Case({ email: sample.email, name: "Bia" })
				.execute()
				.catch((thrown: unknown) => thrown),
		);
		expect((error as { details: unknown }).details).toEqual({
			at: START,
			name: true,
		});
	});

	test("an object that only looks like one is data (#609)", async () => {
		for (const [value, expected] of [
			[{ expr: "$entry.id" }, { expr: "e1" }],
			[{ expr: ["$entry.id"] }, { expr: ["e1"] }],
			[{ expr: { literal: "$5" } }, { expr: "$5" }],
			[
				{ expr: { a: 1 }, unit: "x" },
				{ expr: { a: 1 }, unit: "x" },
			],
			[{ literal: { expr: { not: true } } }, { expr: { not: true } }],
		]) {
			expect(await given(value)).toEqual(expected);
		}
	});

	test("what is wrong in one is refused when declared, with its pointer (#609)", () => {
		const returning = (value: unknown) => () =>
			stepsCase({ steps: [{ return: value }] });
		expect(
			invalidStep(returning({ a: [{ expr: { concat: ["x", "$nope"] } }] })),
		).toMatchObject({
			code: "unbound_reference",
			pointer: "/return/a/0/expr/concat/1",
		} as never);
		expect(invalidStep(returning({ expr: { add: [1, 2] } }))).toMatchObject({
			code: "invalid_expression",
			pointer: "/return/expr",
		} as never);
		expect(invalidStep(returning("$now.year")).code).toBe("unknown_key");
	});

	test("now is a reserved name, told by a clear issue (#609)", () => {
		const reserved = {
			code: "invalid_step_name",
			reason: expect.stringContaining("$now is the time of the call"),
		} as never;
		expect(
			invalidStep(() =>
				stepsCase({
					steps: [{ run: "time", fn: Date.now, as: "now" }, { return: {} }],
				}),
			),
		).toMatchObject(reserved);
		expect(
			invalidStep(() =>
				stepsCase({
					steps: [
						{
							each: "$input.name",
							item: "now",
							steps: [{ run: "a", fn: Date.now }],
						},
						{ return: {} },
					],
				}),
			),
		).toMatchObject(reserved);
	});
});

test("describe() gives a computed value as data (#609)", () => {
	const value = { expr: { concat: ["$input.name", ":", "$now"] } } as const;
	const Name = useCaseOf({
		name: "Name",
		blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
		response: blueprintOf((ctx) => ({ name: ctx.string })),
		steps: [{ return: { name: value } }],
	});
	const described = applicationOf({
		name: "names",
		useCases: { Name },
	}).describe();
	expect(described.useCases.Name?.implementation).toEqual({
		kind: "steps",
		steps: [{ return: { name: value } }],
	});
});

test("strictSteps types $now and what an expression gives (#609)", async () => {
	const base = {
		blueprint: blueprintOf((ctx) => ({
			name: ctx.string,
			nick: ctx.optional.string,
			status: ctx.optionalOf(ctx.enumOf(["draft", "open"])),
			age: ctx.integer,
		})),
		response: blueprintOf((ctx) => ({
			at: ctx.dateTime,
			id: ctx.string,
			status: ctx.enumOf(["draft", "open"]),
			named: ctx.boolean,
		})),
		strictSteps: true,
	} as const;
	class Right extends useCaseOf({
		...base,
		name: "Right",
		steps: [
			{
				return: {
					at: "$now",
					id: { expr: { concat: ["$input.name", ":", "$input.age"] } },
					status: { expr: { coalesce: ["$input.status", "draft"] } },
					named: { expr: { exists: "$input.nick" } },
				},
			},
		],
	}) {}
	const answer = await Right.run({ name: "Ana", age: 3 });
	expect({ ...answer, at: undefined }).toEqual({
		at: undefined as never,
		id: "Ana:3",
		status: "draft",
		named: false,
	});

	const rest = { at: "$now", id: "x", status: "draft", named: true } as const;
	// Declared, not called: the runtime would refuse some of them too.
	const wrong = () => [
		useCaseOf({
			...base,
			name: "Missing",
			steps: [
				// @ts-expect-error: a part may be undefined, and so may the text
				{ return: { ...rest, id: { expr: { concat: ["$input.nick"] } } } },
			],
		}),
		useCaseOf({
			...base,
			name: "OtherStatus",
			steps: [
				{
					return: {
						...rest,
						// @ts-expect-error: "closed" is no status
						status: { expr: { coalesce: ["$input.status", "closed"] } },
					},
				},
			],
		}),
		useCaseOf({
			...base,
			name: "Unknown",
			steps: [
				{
					return: {
						...rest,
						// @ts-expect-error: no such key in the input
						named: { expr: { exists: "$input.nik" } },
					},
				},
			],
		}),
		useCaseOf({
			...base,
			name: "NoKey",
			steps: [
				{
					return: {
						...rest,
						// @ts-expect-error: $now is a text, with no keys
						id: "$now.year",
					},
				},
			],
		}),
	];
	expect(typeof wrong).toBe("function");
});
