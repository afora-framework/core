import { afterEach, describe, expect, test } from "bun:test";
import { failureOf } from "@esteira/core";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	contractOf,
	type Exception,
	implementationOf,
	inMemoryProvider,
	type MemorySpan,
	memoryTracer,
	publishEvents,
	resetApplication,
	useCaseOf,
} from "../../index";
import { stepsOf } from "../../steps";
import { memoryPublisher } from "../../testing";
import {
	Empty,
	RUNNERS,
	type StepsRunner,
	sample,
	User,
	UserAlreadyExists,
	usersRepository,
} from "../use-case/steps/steps.fixtures";

afterEach(() => resetApplication());

/** Registers a user, and fails after the write when `fail` says so. */
function applicationOn({ useCaseOf, registerOf }: StepsRunner) {
	const Users = usersRepository();
	const Register = registerOf(Users);
	const boom = new RangeError("after the write");
	class RegisterTwice extends useCaseOf({
		name: "RegisterTwice",
		blueprint: Register.blueprint,
		response: Empty,
		dependencies: { register: Register, users: Users },
		errors: [UserAlreadyExists],
		steps: [
			{ call: "register", input: "$input" as never, as: "first" },
			{ find: "users.count", args: [], as: "total" },
			{ call: "register", input: "$input" as never },
			{ return: {} },
		],
	}) {}
	class RegisterThenThrow extends useCaseOf({
		name: "RegisterThenThrow",
		blueprint: Register.blueprint,
		response: Empty,
		dependencies: { register: Register },
		steps: [
			{ call: "register", input: "$input" as never },
			{
				run: "boom",
				fn: () => {
					throw boom;
				},
			},
			{ return: {} },
		],
	}) {}
	const Accounts = commandOf({
		name: "Accounts",
		transaction: true,
		events: publishEvents({ publisher: "bus", topic: "users" }),
		useCases: {
			register: Register,
			twice: RegisterTwice,
			throws: RegisterThenThrow,
		},
	});
	const tracer = memoryTracer();
	const bus = memoryPublisher();
	const app = applicationOf({
		name: "accounts",
		entities: { User },
		repositories: { Users },
		exceptions: { UserAlreadyExists },
		useCases: { Register, RegisterTwice, RegisterThenThrow },
		commands: { Accounts },
		publishers: { bus },
		provider: inMemoryProvider(),
		trace: tracer,
	});
	return { app, bus, tracer, boom };
}

const tree = (spans: readonly MemorySpan[]) =>
	spans.map(({ name, parent, status, attributes }) => ({
		name,
		parent: parent?.name,
		status,
		attributes,
	}));

/** What a caller can read of an error, its causes included. */
function readable(error: unknown): unknown {
	if (!(error instanceof Error)) return error;
	const { layer, source, details, trace } = error as Exception;
	return {
		class: error.constructor,
		name: error.name,
		message: error.message,
		layer,
		source,
		details,
		trace,
		keys: Reflect.ownKeys(error).filter((key) => key !== "stack"),
		cause: readable(error.cause),
	};
}

const failure = (run: Promise<unknown>): Promise<unknown> =>
	run.then(
		() => undefined,
		(error) => error,
	);

describe.each(RUNNERS)("a command of steps, on %s", (_, runner) => {
	test("publishes its events after the commit (#362)", async () => {
		const { app, bus } = applicationOn(runner);
		await app.commands.Accounts.run("register", sample);
		expect(bus.published.map(({ event }) => event.name)).toEqual([
			"user.created",
		]);
		expect(await app.repositories.Users.count()).toBe(1);
	});

	test("a step that fails rolls back the writes before it (#362)", async () => {
		const { app, bus } = applicationOn(runner);
		const error = await failure(app.commands.Accounts.run("twice", sample));
		expect((error as Exception).is(UserAlreadyExists)).toBe(true);
		expect(bus.published).toEqual([]);
		expect(await app.repositories.Users.count()).toBe(0);
	});
});

describe("the step engine against the interpreter", () => {
	test("errors have the same class, details, causes and trace frames (#362)", async () => {
		const seen: unknown[] = [];
		for (const [, runner] of RUNNERS) {
			const { app } = applicationOn(runner);
			seen.push([
				readable(await failure(app.commands.Accounts.run("twice", sample))),
				readable(await failure(app.commands.Accounts.run("throws", sample))),
			]);
		}
		expect(seen[1]).toEqual(seen[0]);
		expect(JSON.stringify(seen[1])).not.toMatch(/esteira|step-\d/i);
	});

	test("the spans are the same, with none of the engine (#362)", async () => {
		const seen: ReturnType<typeof tree>[] = [];
		for (const [, runner] of RUNNERS) {
			const { app, tracer } = applicationOn(runner);
			await app.commands.Accounts.run("register", sample);
			await failure(app.commands.Accounts.run("throws", sample));
			seen.push(tree(tracer.spans));
		}
		expect(seen[0]?.length).toBeGreaterThan(5);
		expect(seen[1]).toEqual(seen[0] as never);
	});

	test("what a step throws leaves as it is, whatever it is (#362)", async () => {
		for (const thrown of ["text", undefined, Object.freeze(new Error("f"))]) {
			const seen: unknown[] = [];
			for (const [, { stepsCase }] of RUNNERS) {
				const Case = stepsCase({
					steps: [
						{
							run: "fails",
							fn: () => {
								throw thrown;
							},
						},
						{ return: {} },
					],
				});
				seen.push(readable(await failure(new Case(sample).execute())));
			}
			expect(seen[1]).toEqual(seen[0]);
		}
	});

	test("the engine runs the list of stepsOf, and only that one (#362)", async () => {
		const paths: unknown[] = [];
		for (const [, { stepsCase }] of RUNNERS) {
			const error = new Error("boom");
			const Case = stepsCase({
				steps: [
					{ run: "ok", fn: () => 1, as: "one" },
					{
						run: "fails",
						fn: () => {
							throw error;
						},
					},
					{ return: {} },
				],
			});
			await failure(new Case(sample).execute());
			paths.push(failureOf(error)?.path);
		}
		expect(paths).toEqual([undefined, "step-1"]);
	});
});

describe("stepsOf", () => {
	const Name = blueprintOf((ctx) => ({ name: ctx.string }));
	const steps = [{ return: { name: "$input.name" } }] as const;

	test("gives the list it takes, which stays as it was (#362)", () => {
		const list = stepsOf(steps);
		expect(Array.isArray(list)).toBe(true);
		expect(list as unknown).toEqual(steps);
		expect(Object.keys(list)).toEqual(["0"]);
		expect(Object.getOwnPropertySymbols(steps)).toEqual([]);
	});

	test("names an engine would reserve are free for `as` (#362)", async () => {
		const names = ["parallel", "step", "__x", "then", "toString"];
		const Case = useCaseOf({
			name: "a/b: (c)",
			blueprint: Name,
			response: blueprintOf((ctx) => ({ all: ctx.listOf(ctx.string) })),
			steps: stepsOf([
				...names.map((as) => ({ run: `${as}Run`, fn: () => as, as })),
				{ return: { all: names.map((as) => `$${as}`) } },
			]),
		});
		expect(await Case.run({ name: "a" })).toEqual({ all: names });
	});

	test("runs of one class at the same time do not share what they bind (#362)", async () => {
		const Case = useCaseOf({
			name: "Slow",
			blueprint: Name,
			response: Name,
			steps: stepsOf([
				{
					run: "wait",
					fn: async (name: string) => {
						await Bun.sleep(name === "a" ? 5 : 0);
						return name;
					},
					args: ["$input.name"],
					as: "waited",
				},
				{ return: { name: "$waited" } },
			]),
		});
		expect(
			await Promise.all(["a", "b", "c"].map((name) => Case.run({ name }))),
		).toEqual([{ name: "a" }, { name: "b" }, { name: "c" }]);
	});

	test("implements a contract (#362)", async () => {
		const Echo = implementationOf(
			contractOf({
				name: "Echo",
				route: { method: "post", path: "/echo" },
				blueprint: Name,
				response: Name,
			}),
			{ steps: stepsOf([{ return: { name: "$input.name" } }]) },
		);
		expect(await Echo.run({ name: "a" })).toEqual({ name: "a" });
	});

	test("what is not a list is refused as without it (#362)", () => {
		expect(() =>
			useCaseOf({
				name: "Bad",
				blueprint: Name,
				response: Name,
				steps: stepsOf("no" as never),
			}),
		).toThrow("Expected steps to be a list ending in return.");
	});

	test("strictSteps checks it as a plain list (#362)", () => {
		const Users = usersRepository();
		// Declared, not called: the runtime would reject some of them too.
		const declare = () => [
			useCaseOf({
				name: "Right",
				blueprint: Name,
				response: Name,
				dependencies: { users: Users },
				errors: [UserAlreadyExists],
				strictSteps: true,
				steps: stepsOf([
					{ find: "users.findByEmail", args: ["$input.name"], as: "found" },
					{ ensure: "exists", value: "$found", error: UserAlreadyExists },
					{ change: "$found", key: "name", value: "$input.name" },
					{ update: "users", value: "$found", as: "saved" },
					{
						run: "upper",
						fn: (text: string) => text.toUpperCase(),
						args: ["$saved.name"],
						as: "upper",
					},
					{ return: { name: "$upper" } },
				]),
			}),
			useCaseOf({
				name: "WrongReference",
				blueprint: Name,
				response: Name,
				strictSteps: true,
				// @ts-expect-error: no such key in the input
				steps: stepsOf([{ return: { name: "$input.nope" } }]),
			}),
			useCaseOf({
				name: "WrongResponse",
				blueprint: Name,
				response: blueprintOf((ctx) => ({ total: ctx.integer })),
				strictSteps: true,
				// @ts-expect-error: total is a number
				steps: stepsOf([{ return: { total: "$input.name" } }]),
			}),
			useCaseOf({
				name: "WrongDependency",
				blueprint: Name,
				response: Name,
				dependencies: { users: Users },
				// @ts-expect-error: no such dependency
				steps: stepsOf([{ find: "people.findMany" }, { return: "$input" }]),
			}),
		];
		expect(typeof declare).toBe("function");
	});
});
