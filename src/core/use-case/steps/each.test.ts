import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	exceptionOf,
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
	User,
	usersRepository,
} from "./steps.fixtures";

afterEach(() => resetApplication());

const Names = blueprintOf((ctx) => ({ names: ctx.listOf(ctx.string) }));
const Stopped = exceptionOf<{ name: string }>({
	layer: ExceptionLayers.UseCase,
	name: "Stopped",
	message: ({ name }) => `Stopped at ${name}.`,
});

describe.each(RUNNERS)("each, on %s", (_, { useCaseOf, stepsCase }) => {
	/** Runs `steps` over `names`, bound to `names`, and gives what `say` was called with and the response. */
	async function run(
		names: unknown,
		steps: (say: (as?: string) => object) => unknown[],
		errors: unknown[] = [],
	) {
		const said: unknown[] = [];
		const Case = stepsCase({
			response: Names,
			errors,
			steps: [
				{ run: "list", fn: () => names, as: "names" },
				...steps((as) => ({
					run: "say",
					args: ["$name"],
					fn: async (name: unknown) => {
						// The first ones take longer: order is not left to chance.
						await Bun.sleep(said.length === 0 ? 5 : 0);
						said.push(name);
						return `${name}!`;
					},
					...(as === undefined ? {} : { as }),
				})),
			],
		});
		const outcome = await new Case(sample).execute().then(
			(response: unknown) => ({
				names: (response as { names: string[] }).names,
			}),
			(error: unknown) => ({ error: error as InstanceType<typeof Stopped> }),
		);
		return { said, ...outcome } as {
			said: unknown[];
			names?: string[];
			error?: InstanceType<typeof Stopped>;
		};
	}
	const each = { each: "$names", item: "name" };
	const done = { return: { names: "$names" } };

	test("the items run in order, one at a time, and collect gives a list (#360)", async () => {
		const { said, names } = await run(["a", "b", "c"], (say) => [
			{ ...each, steps: [say("loud")], collect: "$loud", as: "all" },
			{ return: { names: "$all" } },
		]);
		expect(said).toEqual(["a", "b", "c"]);
		expect(names).toEqual(["a!", "b!", "c!"]);
		const empty = await run([], (say) => [
			{ ...each, steps: [say("loud")], collect: "$loud", as: "all" },
			{ return: { names: "$all" } },
		]);
		expect(empty).toEqual({ said: [], names: [] });
	});

	test("an item a when skips gives nothing to collect (#360)", async () => {
		const { said, names } = await run(["a", "b", "c"], (say) => [
			{
				...each,
				steps: [{ ...say("loud"), when: { ne: ["$name", "b"] } }],
				collect: "$loud",
				as: "all",
			},
			{ return: { names: "$all" } },
		]);
		expect(said).toEqual(["a", "c"]);
		expect(names).toEqual(["a!", "c!"]);
	});

	test("above the limit it throws before running (#360)", async () => {
		const steps = (say: () => object) => [
			{ ...each, limit: 2, steps: [say()] },
			done,
		];
		expect((await run(["a", "b"], steps)).said).toEqual(["a", "b"]);
		const { said, error } = await run(["a", "b", "c"], steps);
		expect(said).toEqual([]);
		expect(error?.name).toBe("InvalidUseCaseStep");
		expect(error?.details).toMatchObject({ index: 1, code: "limit_exceeded" });
	});

	test("what is not a list is refused (#360)", async () => {
		for (const names of [undefined, null, "abc", { length: 1 }]) {
			const { said, error } = await run(names, (say) => [
				{ ...each, steps: [say()] },
				{ return: { names: [] } },
			]);
			expect(said).toEqual([]);
			expect(error?.details).toMatchObject({
				index: 1,
				code: "invalid_target",
			});
		}
	});

	test("an error in the middle stops it, keeps its class and carries the item index (#360)", async () => {
		const { said, error } = await run(
			["a", "b", "c"],
			(say) => [
				{
					...each,
					steps: [
						{
							ensure: { ne: ["$name", "b"] },
							error: Stopped,
							details: { name: "$name" },
						},
						say(),
					],
				},
				done,
			],
			[Stopped],
		);
		expect(said).toEqual(["a"]);
		expect(error).toBeInstanceOf(Stopped);
		expect(error?.details).toEqual({ name: "b" });
		expect(error?.message).toBe("Stopped at b.");
		expect(error?.trace.map(({ source }) => source)).toContain(
			"Case (step 1, item 1)",
		);
	});

	test("a step that fails in an item says which step it is (#360)", async () => {
		const { error } = await run(["a"], () => [
			{ ...each, steps: [{ change: "$name", key: "x", value: 1 }] },
			done,
		]);
		expect(error?.details).toMatchObject({ index: 1, pointer: "/steps/0" });
	});

	test("a return in it ends the use case (#360)", async () => {
		const { said, names } = await run(["a", "b", "c"], (say) => [
			{
				...each,
				steps: [
					say("loud"),
					{ when: { eq: ["$name", "b"] }, return: { names: ["$loud"] } },
				],
			},
			done,
		]);
		expect(said).toEqual(["a", "b"]);
		expect(names).toEqual(["b!"]);
	});

	test("each and cases nest, and an outer when skips it all (#360)", async () => {
		const { said, names } = await run([["a", "b"], ["c"]], (say) => [
			{
				each: "$names",
				item: "group",
				steps: [
					{
						each: "$group",
						item: "name",
						steps: [
							{
								cases: "$name",
								of: { b: [] },
								default: [say()],
							},
						],
					},
				],
			},
			{
				...each,
				when: { eq: [1, 2] },
				steps: [{ return: { names: [] } }],
				collect: "$name",
				as: "none",
			},
			{ when: { exists: "$none" }, return: { names: ["wrong"] } },
			{ return: { names: ["end"] } },
		]);
		expect(said).toEqual(["a", "c"]);
		expect(names).toEqual(["end"]);
	});

	test("an error in the middle: what was written stays, or a transaction undoes it (#360)", async () => {
		const Users = usersRepository();
		class Save extends useCaseOf({
			name: "Save",
			blueprint: Names,
			response: Empty,
			dependencies: { users: Users },
			errors: [Stopped],
			steps: [
				{
					each: "$input.names",
					item: "name",
					steps: [
						{
							ensure: { ne: ["$name", "stop"] },
							error: Stopped,
							details: { name: "$name" },
						},
						{
							build: User,
							values: { name: "$name", email: "$name", password: "h" },
							as: "user",
						},
						{ create: "users", value: "$user" },
					],
				},
				{ return: {} },
			],
		}) {}
		for (const [transaction, left] of [
			[false, 1],
			[true, 0],
		] as const) {
			resetApplication();
			const app = applicationOf({
				name: "saves",
				entities: { User },
				repositories: { Users },
				exceptions: { Stopped },
				useCases: { Save },
				commands: {
					Saves: commandOf({
						name: "Saves",
						transaction,
						useCases: { save: Save },
					}),
				},
				provider: inMemoryProvider(),
			});
			const before = await app.repositories.Users.count();
			const error = await app.commands.Saves.run("save", {
				names: [`${transaction}@example.com`, "stop", "b@example.com"],
			}).catch((thrown: { name: string }) => thrown);
			expect((error as { name: string }).name).toBe("Stopped");
			expect((await app.repositories.Users.count()) - before).toBe(left);
		}
	});
});

describe("the declaration of each", () => {
	const [, { stepsCase }] = RUNNERS[0] as (typeof RUNNERS)[number];
	const end = { return: {} };
	const bind = (as: string) => ({ run: `${as}Of`, fn: () => 1, as });
	const each = { each: "$input.name", item: "one", steps: [bind("a")] };
	const refuse = (steps: unknown[]) => {
		const { index, code, pointer } = invalidStep(() =>
			stepsCase({ steps, errors: [InvalidCredentials] }),
		) as ReturnType<typeof invalidStep> & { pointer?: string };
		return [index, code, ...(pointer === undefined ? [] : [pointer])];
	};

	test("a malformed each is refused (#360)", () => {
		const step = (more: object) => refuse([{ ...each, ...more }, end]);
		expect(step({ each: ["a"] })).toEqual([0, "invalid_reference"]);
		for (const item of ["input", "delivery", "1a", 1]) {
			expect(step({ item })).toEqual([0, "invalid_step_name", "/item"]);
		}
		expect(step({ steps: [] })).toEqual([0, "invalid_step", "/steps"]);
		for (const limit of [0, -1, 1.5, "$input.name", Number.NaN]) {
			expect(step({ limit })).toEqual([0, "invalid_step", "/limit"]);
		}
		expect(step({ as: "x" })).toEqual([0, "invalid_step"]);
		expect(step({ collect: "$a" })).toEqual([0, "invalid_step"]);
		expect(step({ collect: "$b", as: "x" })).toEqual([0, "unbound_reference"]);
		expect(step({ concurrency: 2 })).toEqual([0, "invalid_step"]);
		expect(refuse([bind("one"), each, end])).toEqual([
			1,
			"invalid_step_name",
			"/item",
		]);
	});

	test("the item and what its steps bind are not in scope after it (#360)", () => {
		const read = (ref: string) => ({ run: "read", fn: () => 1, args: [ref] });
		expect(refuse([each, read("$one"), end])).toEqual([1, "unbound_reference"]);
		expect(refuse([each, read("$a"), end])).toEqual([1, "unbound_reference"]);
		// So another step may bind the names again.
		expect(() =>
			stepsCase({
				steps: [
					each,
					{ ...each, steps: [end] },
					{ run: "x", fn: () => 1, as: "a" },
					end,
				],
			}),
		).not.toThrow();
		// A list that returns for each item does not return for an empty list.
		expect(refuse([{ ...each, steps: [end] }])).toEqual([1, "missing_return"]);
	});

	test("describe gives its steps (#360)", () => {
		const Users = usersRepository();
		const Check = useCaseOf({
			name: "Check",
			blueprint: Names,
			response: Empty,
			dependencies: { users: Users },
			steps: [
				{
					each: "$input.names",
					item: "name",
					steps: [{ build: User, values: {}, as: "user" }],
					collect: "$user.id",
					limit: 10,
					as: "ids",
				},
				{ return: {} },
			],
		});
		const { useCases } = applicationOf({
			name: "checks",
			entities: { User },
			repositories: { Users },
			useCases: { Check },
		} as never).describe() as { useCases: Record<string, unknown> };
		expect(useCases.Check).toMatchObject({
			implementation: {
				steps: [
					{
						each: "$input.names",
						item: "name",
						steps: [{ build: "User", values: {}, as: "user" }],
						collect: "$user.id",
						limit: 10,
						as: "ids",
					},
					{ return: {} },
				],
			},
		});
	});
});

test("strictSteps types the item from the list, and as as a list (#360)", async () => {
	const base = {
		blueprint: blueprintOf((ctx) => ({
			names: ctx.listOf(ctx.string),
			sizes: ctx.listOf(ctx.number),
			title: ctx.string,
		})),
		response: Names,
		strictSteps: true,
	} as const;
	const shout = (name: string) => name.toUpperCase();
	class Right extends useCaseOf({
		...base,
		name: "Right",
		steps: [
			{
				each: "$input.names",
				item: "name",
				steps: [
					{
						when: { ne: ["$name", "b"] },
						run: "shout",
						fn: shout,
						args: ["$name"],
						as: "loud",
					},
				],
				collect: "$loud",
				as: "all",
			},
			{ return: { names: "$all" } },
		],
	}) {}
	expect(
		await Right.run({ names: ["a", "b", "c"], sizes: [], title: "x" }),
	).toEqual({
		names: ["A", "C"],
	});

	const wrong = () => [
		useCaseOf({
			...base,
			name: "WrongItem",
			steps: [
				{
					each: "$input.sizes",
					item: "size",
					steps: [
						// @ts-expect-error: a size is a number
						{ run: "shout", fn: shout, args: ["$size"] },
					],
				},
				{ return: { names: "$input.names" } },
			],
		}),
		useCaseOf({
			...base,
			name: "WrongCollected",
			steps: [
				{
					each: "$input.sizes",
					item: "size",
					steps: [{ run: "one", fn: () => 1 }],
					collect: "$size",
					as: "all",
				},
				// @ts-expect-error: a list of numbers
				{ return: { names: "$all" } },
			],
		}),
		useCaseOf({
			...base,
			name: "NotAList",
			steps: [
				{
					// @ts-expect-error: a number is not a list
					each: "$input.names.length",
					item: "n",
					steps: [{ return: { names: [] } }],
				},
				{ return: { names: "$input.names" } },
			],
		}),
		useCaseOf({
			...base,
			name: "ItemAfter",
			steps: [
				{
					each: "$input.names",
					item: "name",
					steps: [{ run: "one", fn: () => 1 }],
				},
				// @ts-expect-error: the item is not in scope after its steps
				{ return: { names: ["$name"] } },
			],
		}),
	];
	expect(typeof wrong).toBe("function");
});
