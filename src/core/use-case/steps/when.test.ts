import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	resetApplication,
	useCaseOf,
} from "../../../index";
import {
	Empty,
	InvalidCredentials,
	invalidStep,
	RUNNERS,
	sample,
	seedUser,
	User,
	UserAlreadyExists,
	usersRepository,
} from "./steps.fixtures";

afterEach(() => resetApplication());

const Text = blueprintOf((ctx) => ({ text: ctx.optionalOf(ctx.string) }));
const never = { eq: [1, 2] };
const always = { eq: [1, 1] };

describe.each(RUNNERS)(
	"steps that decide, on %s",
	(_, { useCaseOf, stepsCase }) => {
		/** Runs `steps`, whose functions say their names in `ran`, and gives the response. */
		async function run(
			steps: (say: (name: string, as?: string) => object) => unknown[],
			input: object = {},
		) {
			const ran: string[] = [];
			const Case = stepsCase({
				response: Text,
				steps: steps((name, as) => ({
					run: name,
					fn: () => {
						ran.push(name);
						return name;
					},
					...(as === undefined ? {} : { as }),
				})),
			});
			const { text } = await new Case({ ...sample, ...input }).execute();
			return { ran, text };
		}

		test("a step whose when does not hold is skipped, and its as is undefined (#359)", async () => {
			const { ran, text } = await run((say) => [
				{ ...say("skipped", "a"), when: never },
				{ ...say("kept", "b"), when: always },
				{ ...say("after", "c"), when: { exists: "$a" } },
				{ return: { text: "$a" }, when: { not: { exists: "$b" } } },
				{ return: { text: "$b" } },
			]);
			expect(ran).toEqual(["kept"]);
			expect(text).toBe("kept");
		});

		test("a skipped ensure does not throw, and its value is not read (#359)", async () => {
			const Case = stepsCase({
				errors: [InvalidCredentials],
				steps: [
					{
						ensure: "true",
						value: false,
						error: InvalidCredentials,
						when: { eq: ["$input.name", "Bia"] },
					},
					{ return: {} },
				],
			});
			expect(await new Case(sample).execute()).toEqual({});
			const error = await new Case({ ...sample, name: "Bia" })
				.execute()
				.catch((thrown) => thrown);
			expect(error.name).toBe("InvalidCredentials");
		});

		test("a return under when ends the use case with that response (#359)", async () => {
			const steps = (say: (name: string) => object) => [
				say("first"),
				{ when: { eq: ["$input.name", "Ana"] }, return: { text: "early" } },
				say("second"),
				{ return: { text: "late" } },
			];
			expect(await run(steps)).toEqual({ ran: ["first"], text: "early" });
			expect(await run(steps, { name: "Bia" })).toEqual({
				ran: ["first", "second"],
				text: "late",
			});
		});

		test("the response of an early return is validated (#359)", async () => {
			const Case = stepsCase({
				response: Text,
				steps: [
					{ when: always, return: { text: 1 } },
					{ return: { text: "a" } },
				],
			});
			const error = await new Case(sample).execute().catch((thrown) => thrown);
			expect(error.name).toBe("InvalidUseCaseResponse");
		});

		test("present and absent: one of the two runs (#359)", async () => {
			const upsert = (Users: ReturnType<typeof usersRepository>) =>
				stepsCase({
					response: Text,
					dependencies: { users: Users },
					steps: [
						{
							find: "users.findByEmail",
							args: ["$input.email"],
							as: "existing",
						},
						{
							cases: "$existing",
							present: [
								{ change: "$existing", key: "name", value: "$input.name" },
								{ update: "users", value: "$existing", as: "saved" },
							],
							absent: [
								{
									build: User,
									values: {
										name: "$input.name",
										email: "$input.email",
										password: "h",
									},
									as: "built",
								},
								{ create: "users", value: "$built", as: "saved" },
							],
						},
						{ return: { text: "$saved.name" } },
					],
				});
			const Users = usersRepository();
			const Case = upsert(Users);
			expect(await new Case(sample).execute()).toEqual({ text: "Ana" });
			expect(await new Case({ ...sample, name: "Bia" }).execute()).toEqual({
				text: "Bia",
			});
			expect(await Users.count()).toBe(1);
		});

		test("of: the list with the name of the value runs, else default, else none (#359)", async () => {
			const steps =
				(more: object = {}) =>
				(say: (name: string) => object) => [
					{
						cases: "$input.name",
						of: { Ana: [say("ana")], "2": [say("two")], Nil: [] },
						...("default" in more ? { default: [say("other")] } : {}),
					},
					{ return: {} },
				];
			const ranFor = async (name: string, more?: object) =>
				(await run(steps(more), { name })).ran;
			expect(await ranFor("Ana")).toEqual(["ana"]);
			expect(await ranFor("2")).toEqual(["two"]);
			expect(await ranFor("Bia")).toEqual([]);
			expect(await ranFor("Bia", { default: true })).toEqual(["other"]);
			expect(await ranFor("Nil", { default: true })).toEqual([]);
			// A name every object has is not a case.
			expect(await ranFor("toString", { default: true })).toEqual(["other"]);
		});

		test("of: a number and a boolean choose the case written as in JSON (#359)", async () => {
			for (const [value, expected] of [
				[2, "two"],
				[true, "yes"],
				[null, "other"],
				[["2"], "other"],
			] as const) {
				const { ran } = await run((say) => [
					{ run: "value", fn: () => value, as: "value" },
					{
						cases: "$value",
						of: { 2: [say("two")], true: [say("yes")] },
						default: [say("other")],
					},
					{ return: {} },
				]);
				expect(ran).toEqual([expected]);
			}
		});

		test("a return in a case ends the use case, at any depth (#359)", async () => {
			const steps = (say: (name: string) => object) => [
				{
					cases: "$input.name",
					of: {
						Ana: [
							{
								cases: "$input.email",
								present: [say("inner"), { return: { text: "deep" } }],
							},
							say("after"),
						],
						Bia: [{ return: { text: "bia" } }],
					},
				},
				say("last"),
				{ return: { text: "end" } },
			];
			expect(await run(steps)).toEqual({ ran: ["inner"], text: "deep" });
			expect(await run(steps, { name: "Bia" })).toEqual({
				ran: [],
				text: "bia",
			});
			expect(await run(steps, { name: "Caio" })).toEqual({
				ran: ["last"],
				text: "end",
			});
		});

		test("cases that all return need no return after them (#359)", async () => {
			const { text } = await run(() => [
				{
					cases: "$input.name",
					present: [{ return: { text: "here" } }],
					absent: [{ return: { text: "gone" } }],
				},
			]);
			expect(text).toBe("here");
		});

		test("a step that fails while it runs in a case says where it is (#359)", async () => {
			const Case = stepsCase({
				steps: [
					{
						cases: "$input.name",
						present: [
							{ run: "ok", fn: () => 1 },
							{ change: "$input.email", key: "name", value: "x" },
						],
					},
					{ return: {} },
				],
			});
			const error = await new Case(sample).execute().catch((thrown) => thrown);
			expect(error.details).toEqual({
				index: 0,
				code: "invalid_target",
				pointer: "/present/1",
				reason: "change must reference a record or entity. At /present/1.",
			});
		});

		test("an early return commits the transaction, and an error in a case rolls it back (#359)", async () => {
			const Users = usersRepository();
			class Save extends useCaseOf({
				name: "Save",
				blueprint: blueprintOf((ctx) => ({
					name: ctx.string,
					email: ctx.email,
				})),
				response: Empty,
				dependencies: { users: Users },
				errors: [UserAlreadyExists],
				steps: [
					{
						build: User,
						values: {
							name: "$input.name",
							email: "$input.email",
							password: "h",
						},
						as: "user",
					},
					{ create: "users", value: "$user" },
					{ when: { eq: ["$input.name", "Ana"] }, return: {} },
					{
						cases: "$input.name",
						present: [
							{
								ensure: "absent",
								value: "$input.name",
								error: UserAlreadyExists,
								details: { email: "$input.email" },
							},
						],
					},
					{ return: {} },
				],
			}) {}
			const app = applicationOf({
				name: "saves",
				entities: { User },
				repositories: { Users },
				exceptions: { UserAlreadyExists },
				useCases: { Save },
				commands: {
					Saves: commandOf({
						name: "Saves",
						transaction: true,
						useCases: { save: Save },
					}),
				},
				provider: inMemoryProvider(),
			});
			const { Saves } = app.commands;
			await Saves.run("save", { name: "Ana", email: "ana@example.com" });
			expect(await app.repositories.Users.count()).toBe(1);
			const error = await Saves.run("save", {
				name: "Bia",
				email: "bia@example.com",
			}).catch((thrown: { name: string }) => thrown);
			expect((error as { name: string }).name).toBe("UserAlreadyExists");
			expect(await app.repositories.Users.count()).toBe(1);
		});
	},
);

describe("the declaration of steps that decide", () => {
	const [, { stepsCase }] = RUNNERS[0] as (typeof RUNNERS)[number];
	const refuse = (steps: unknown[]) => {
		const { index, code, pointer } = invalidStep(() =>
			stepsCase({ steps, errors: [InvalidCredentials] }),
		) as ReturnType<typeof invalidStep> & { pointer?: string };
		return [index, code, ...(pointer === undefined ? [] : [pointer])];
	};
	const end = { return: {} };
	const bind = (as: string) => ({ run: `${as}Of`, fn: () => 1, as });

	test("a name is visible after a case only when every case binds it (#359)", () => {
		const read = { run: "read", fn: () => 1, args: ["$a"] };
		const cases = (more: object) => [
			{ cases: "$input.name", ...more },
			read,
			end,
		];
		const a = [bind("a")];
		const other = [{ run: "b", fn: () => 1, as: "a" }];
		const returns = [end];
		const unbound = [1, "unbound_reference"];
		expect(refuse(cases({ present: a }))).toEqual(unbound);
		expect(refuse(cases({ present: a, absent: [] }))).toEqual(unbound);
		expect(refuse(cases({ of: { x: a, y: other } }))).toEqual(unbound);
		expect(refuse(cases({ of: { x: a, y: [] }, default: other }))).toEqual(
			unbound,
		);
		expect(refuse(cases({ present: a, absent: other, when: always }))).toEqual(
			unbound,
		);
		for (const right of [
			{ present: a, absent: other },
			{ of: { x: a }, default: other },
			// One that returns never reaches what reads the name.
			{ present: a, absent: returns },
		]) {
			expect(() => stepsCase({ steps: cases(right) })).not.toThrow();
		}
		// A name only one case binds is free again after them.
		expect(() =>
			stepsCase({
				steps: [{ cases: "$input.name", present: a }, ...other, read, end],
			}),
		).not.toThrow();
	});

	test("a case reads what is bound around it, and not what another binds (#359)", () => {
		const read = { run: "read", fn: () => 1, args: ["$a"] };
		expect(() =>
			stepsCase({
				steps: [bind("a"), { cases: "$input.name", present: [read] }, end],
			}),
		).not.toThrow();
		expect(
			refuse([
				{ cases: "$input.name", present: [bind("a")], absent: [read] },
				end,
			]),
		).toEqual([0, "unbound_reference", "/absent/0"]);
		expect(
			refuse([bind("a"), { cases: "$a", of: { "x/y": [bind("a")] } }, end]),
		).toEqual([1, "invalid_step_name", "/of/x~1y/0"]);
	});

	test("a list that does not always return, or goes on after it, is refused (#359)", () => {
		expect(refuse([{ return: {}, when: always }])).toEqual([
			1,
			"missing_return",
		]);
		expect(refuse([{ cases: "$input.name", present: [end] }])).toEqual([
			1,
			"missing_return",
		]);
		expect(
			refuse([{ cases: "$input.name", present: [end], absent: [end] }, end]),
		).toEqual([0, "misplaced_return"]);
		expect(
			refuse([{ cases: "$input.name", present: [end, bind("a")] }, end]),
		).toEqual([0, "misplaced_return", "/present/0"]);
	});

	test("malformed cases and conditions are refused (#359)", () => {
		const step = (more: object) =>
			refuse([{ cases: "$input.name", ...more }, end]);
		const invalid = [0, "invalid_step"];
		expect(step({})).toEqual(invalid);
		expect(step({ of: {} })).toEqual(invalid);
		expect(step({ of: [[]] })).toEqual(invalid);
		expect(step({ default: [] })).toEqual(invalid);
		expect(step({ of: { a: [] }, present: [] })).toEqual(invalid);
		expect(step({ present: [], as: "x" })).toEqual(invalid);
		expect(step({ present: {} })).toEqual([...invalid, "/present"]);
		expect(step({ of: { a: 1 } })).toEqual([...invalid, "/of/a"]);
		expect(step({ of: JSON.parse('{ "__proto__": [] }') })).toEqual([
			...invalid,
			"/of",
		]);
		expect(refuse([{ cases: "name", present: [] }, end])).toEqual([
			0,
			"invalid_reference",
		]);
		expect(refuse([{ ...bind("a"), when: true }, end])).toEqual([
			0,
			"invalid_expression",
			"/when",
		]);
		expect(refuse([{ ...bind("a"), when: { not: "$a" } }, end])).toEqual([
			0,
			"unbound_reference",
			"/when/not",
		]);
		expect(step({ present: [bind("delivery")] })).toEqual([
			0,
			"invalid_step_name",
			"/present/0",
		]);
		let deep: object[] = [];
		for (let level = 0; level < 40; level++)
			deep = [{ cases: "$input.name", present: deep }];
		expect(refuse([...deep, end])[1]).toBe("invalid_step");
	});

	test("an application checks and describes what a case holds (#359)", () => {
		const Users = usersRepository();
		const steps = [
			{
				cases: "$input.text",
				of: {
					a: [
						{ ensure: "absent", value: 1, error: InvalidCredentials },
						{ run: "f", fn: () => 1, when: always },
					],
				},
				default: [{ build: User, values: {}, as: "user" }],
			},
			{ return: {}, when: never },
			end,
		];
		const Check = useCaseOf({
			name: "Check",
			blueprint: Text,
			response: Empty,
			dependencies: { users: Users },
			errors: [InvalidCredentials],
			steps: steps as never,
		});
		const settings = {
			name: "checks",
			exceptions: { InvalidCredentials },
			repositories: { Users },
			useCases: { Check },
		};
		const missing = () => {
			try {
				applicationOf({
					...settings,
					entities: { User },
					exceptions: {},
				} as never);
			} catch (error) {
				return String((error as Error).message);
			}
		};
		expect(missing()).toContain("InvalidCredentials");
		const { useCases } = applicationOf({
			...settings,
			entities: { User },
		} as never).describe() as { useCases: Record<string, unknown> };
		expect(useCases.Check).toMatchObject({
			implementation: {
				kind: "steps",
				steps: [
					{
						cases: "$input.text",
						of: {
							a: [
								{ ensure: "absent", value: 1, error: "InvalidCredentials" },
								{ run: "f", fn: { kind: "opaque" }, when: always },
							],
						},
						default: [{ build: "User", values: {}, as: "user" }],
					},
					{ return: {}, when: never },
					end,
				],
			},
		});
	});
});

test("strictSteps follows the scope of when and cases (#359)", async () => {
	const Users = usersRepository();
	const base = {
		blueprint: blueprintOf((ctx) => ({
			email: ctx.email,
			nick: ctx.optionalOf(ctx.string),
		})),
		response: blueprintOf((ctx) => ({ name: ctx.string })),
		dependencies: { users: Users },
		errors: [UserAlreadyExists],
		strictSteps: true,
	} as const;
	const letter = () => "a";
	const lengthOf = (text: string) => text.length;
	const find = {
		find: "users.findByEmail",
		args: ["$input.email"],
		as: "found",
	} as const;
	class Right extends useCaseOf({
		...base,
		name: "Right",
		steps: [
			find,
			// What the condition says exists is there for the step.
			{
				when: { and: [{ exists: "$found" }, { exists: "$input.nick" }] },
				change: "$found",
				key: "name",
				value: "$input.nick",
			},
			{
				cases: "$found",
				present: [{ update: "users", value: "$found", as: "saved" }],
				absent: [
					{
						build: User,
						values: { name: "New", email: "$input.email", password: "h" },
						as: "built",
					},
					{ create: "users", value: "$built", as: "saved" },
				],
			},
			{ find: "users.findByEmail", args: ["$saved.email"], as: "again" },
			{ when: { not: { exists: "$again" } }, return: { name: "none" } },
			// And after the return, it does.
			{ return: { name: "$again.name" } },
		],
	}) {}
	// Beside a condition that says nothing of it, a name still exists (#295).
	useCaseOf({
		...base,
		name: "RightAnd",
		steps: [
			find,
			{
				when: { and: [{ exists: "$found" }, { eq: ["$input.email", "a"] }] },
				update: "users",
				value: "$found",
			},
			{
				ensure: { and: [{ eq: ["$found.name", "a"] }, { exists: "$found" }] },
				error: UserAlreadyExists,
			},
			{ return: { name: "$found.name" } },
		],
	});
	// So does the one that chose `present`, once `absent` returned (#295).
	useCaseOf({
		...base,
		name: "RightAbsent",
		steps: [
			find,
			{ cases: "$found", present: [], absent: [{ return: { name: "none" } }] },
			{ return: { name: "$found.name" } },
		],
	});
	// With no `present` at all, too (#295).
	useCaseOf({
		...base,
		name: "RightOnlyAbsent",
		steps: [
			find,
			{ cases: "$found", absent: [{ return: { name: "none" } }] },
			{ return: { name: "$found.name" } },
		],
	});
	// An item of a list, and a key of it, that a condition found (#295).
	useCaseOf({
		...base,
		name: "RightItem",
		steps: [
			{ find: "users.findMany", as: "all" },
			{
				when: { exists: "$all.0" },
				update: "users",
				value: "$all.0",
				as: "first",
			},
			{ when: { exists: "$all.0" }, return: { name: "$all.0.name" } },
			{ ensure: "exists", value: "$all.1.name", error: UserAlreadyExists },
			{ return: { name: "$all.1.name" } },
		],
	});
	// And a key of what a step found (#295).
	useCaseOf({
		...base,
		name: "RightKey",
		steps: [
			{ ensure: "exists", value: "$input.nick", error: UserAlreadyExists },
			{ return: { name: "$input.nick" } },
		],
	});
	await seedUser(Users);
	expect((await Right.run({ email: sample.email, nick: "Bia" })).name).toBe(
		"Bia",
	);
	expect((await Right.run({ email: "new@example.com" })).name).toBe("New");

	// Declared, not called: the runtime would refuse some of them too.
	const wrong = () => [
		useCaseOf({
			...base,
			name: "MaybeSkipped",
			steps: [
				{ run: "a", fn: letter, as: "a", when: { exists: "$input.nick" } },
				// @ts-expect-error: `a` is undefined when the step was skipped
				{ return: { name: "$a" } },
			],
		}),
		useCaseOf({
			...base,
			name: "WrongInACase",
			steps: [
				find,
				{
					cases: "$found",
					present: [
						// @ts-expect-error: a user has no such key
						{ run: "a", fn: lengthOf, args: ["$found.nme"] },
					],
				},
				{ return: { name: "a" } },
			],
		}),
		useCaseOf({
			...base,
			name: "BoundInOne",
			steps: [
				{
					cases: "$input.nick",
					of: { a: [{ run: "a", fn: letter, as: "a" }] },
					default: [],
				},
				// @ts-expect-error: only one case binds it
				{ return: { name: "$a" } },
			],
		}),
		useCaseOf({
			...base,
			name: "WrongEarlyReturn",
			steps: [
				// @ts-expect-error: the response has a text
				{ when: { exists: "$input.nick" }, return: { name: 1 } },
				{ return: { name: "a" } },
			],
		}),
		useCaseOf({
			...base,
			name: "WrongCondition",
			steps: [
				// @ts-expect-error: no such key in the input
				{ when: { exists: "$input.nik" }, return: { name: "a" } },
				{ return: { name: "a" } },
			],
		}),
	];
	expect(typeof wrong).toBe("function");
});
