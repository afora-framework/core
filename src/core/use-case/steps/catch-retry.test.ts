import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type useCaseOf as declareUseCase,
	type EventDefinition,
	ExceptionLayers,
	entityOf,
	eventOf,
	exceptionOf,
	inMemoryProvider,
	RepositoryUniqueViolation,
	repositoryOf,
	resetApplication,
	UseCaseEntityConflict,
} from "../../../index";
import { statusOf } from "../../output/status";
import {
	Empty,
	invalidStep,
	RUNNERS,
	sample,
	User,
	UserAlreadyExists,
	usersRepository,
} from "./steps.fixtures";

afterEach(() => resetApplication());

const Unavailable = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Unavailable",
	message: "The directory does not answer.",
});
const DirectoryError = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "DirectoryError",
	message: "socket closed",
});
const Text = blueprintOf((ctx) => ({ text: ctx.string }));
const Id = blueprintOf((ctx) => ({ id: ctx.string }));

/** A function that throws each of `errors`, one per call, then gives `value`. */
function flaky(errors: readonly unknown[], value: unknown = "done") {
	const calls = { count: 0 };
	const fn = async () => {
		const error = errors[calls.count++];
		if (error !== undefined) throw error;
		return value;
	};
	return { fn, calls };
}
const down = () => new DirectoryError({ source: "Directory" });

const failureOf = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		return error as InstanceType<typeof Unavailable>;
	}
	throw new Error("Expected a failure.");
};

describe.each(RUNNERS)("catch and retry, on %s", (_, runner) => {
	const { stepsCase } = runner;
	const useCaseOf = runner.useCaseOf as typeof declareUseCase;

	/** Runs a `run` step with `options` over `fn`, and returns its result. */
	const running = (
		fn: () => unknown,
		options: object,
		errors = [Unavailable],
	) =>
		stepsCase({
			response: Text,
			errors,
			steps: [
				{ run: "ask", fn, as: "text", ...options },
				{ return: { text: "$text" } },
			],
		});

	describe("catch", () => {
		test("maps an exception by its name, and keeps the cause and the trace (#361)", async () => {
			const original = down();
			const Case = running(flaky([original]).fn, {
				catch: { DirectoryError: Unavailable },
			});
			const error = await failureOf(() => new Case(sample).execute());
			expect(error).toBeInstanceOf(Unavailable);
			expect(error.name).toBe("Unavailable");
			expect(error.message).toBe("The directory does not answer.");
			expect(error.origin).toBe(original);
			expect(error.trace.map(({ name, source }) => [name, source])).toEqual([
				["DirectoryError", "Directory"],
				["Unavailable", "Case"],
				["Unavailable", "Case"],
			]);
			expect(statusOf(error, { errors: [Unavailable] })).toBe(422);
		});

		test("knows an error that is not an exception by its own name, or as UnexpectedError (#361)", async () => {
			for (const name of ["TypeError", "UnexpectedError"]) {
				const Case = running(flaky([new TypeError("boom")]).fn, {
					catch: { [name]: Unavailable },
				});
				const error = await failureOf(() => new Case(sample).execute());
				expect(error).toBeInstanceOf(Unavailable);
				expect(error.origin.name).toBe("UnexpectedError");
				expect((error.origin.cause as Error).message).toBe("boom");
			}
		});

		test("the cause of a failed query keeps neither its SQL nor its parameters (#361)", async () => {
			const query = Object.assign(new Error("Failed query: insert hunter2"), {
				query: "insert",
				params: ["hunter2"],
			});
			const Case = running(flaky([query]).fn, {
				catch: { UnexpectedError: Unavailable },
			});
			const error = await failureOf(() => new Case(sample).execute());
			expect(error).toBeInstanceOf(Unavailable);
			expect(error.toString()).not.toContain("hunter2");
			expect(Bun.inspect(error)).not.toContain("hunter2");
		});

		test("an error it does not list passes unchanged (#361)", async () => {
			const Case = running(flaky([down()]).fn, {
				catch: { TypeError: Unavailable },
			});
			const error = await failureOf(() => new Case(sample).execute());
			expect(error).toBeInstanceOf(DirectoryError);
		});

		test("maps the error of a use case it calls and of a repository (#361)", async () => {
			const Child = class extends useCaseOf({
				name: "Child",
				blueprint: Empty,
				response: Empty,
				steps: [{ run: "ask", fn: flaky([down()]).fn }, { return: {} }],
			}) {};
			const Calls = stepsCase({
				dependencies: { child: Child },
				errors: [Unavailable],
				steps: [
					{ call: "child", input: {}, catch: { DirectoryError: Unavailable } },
					{ return: {} },
				],
			});
			expect(await failureOf(() => new Calls(sample).execute())).toBeInstanceOf(
				Unavailable,
			);

			const Users = usersRepository();
			await Users.create(
				new User({ name: "A", email: sample.email, password: "h" }),
			);
			const Creates = stepsCase({
				dependencies: { users: Users },
				errors: [Unavailable],
				steps: [
					{
						build: User,
						values: { name: "B", email: "$input.email", password: "h" },
						as: "user",
					},
					{
						create: "users",
						value: "$user",
						catch: { RepositoryUniqueViolation: Unavailable },
					},
					{ return: {} },
				],
			});
			const error = await failureOf(() => new Creates(sample).execute());
			expect(error).toBeInstanceOf(Unavailable);
			expect(error.is(RepositoryUniqueViolation)).toBe(true);
		});
	});

	describe("retry", () => {
		const retry = { times: 2, when: ["DirectoryError"] };

		test("stops when the step succeeds (#361)", async () => {
			const { fn, calls } = flaky([down()]);
			expect(await new (running(fn, { retry }))(sample).execute()).toEqual({
				text: "done",
			});
			expect(calls.count).toBe(2);
		});

		test("stops at an exception it does not list (#361)", async () => {
			const { fn, calls } = flaky([down(), new TypeError("boom")]);
			const error = await failureOf(() =>
				new (running(fn, { retry }))(sample).execute(),
			);
			expect(error.message).toBe("boom");
			expect(calls.count).toBe(2);
		});

		test("runs `times` more at most, then catch maps the last error (#361)", async () => {
			const last = down();
			const { fn, calls } = flaky([down(), down(), last]);
			const error = await failureOf(() =>
				new (running(fn, {
					retry,
					catch: { DirectoryError: Unavailable },
				}))(sample).execute(),
			);
			expect(calls.count).toBe(3);
			expect(error).toBeInstanceOf(Unavailable);
			expect(error.origin).toBe(last);
		});

		test("waits `delay` between two attempts (#361)", async () => {
			const { fn } = flaky([down(), down()]);
			const started = performance.now();
			await new (running(fn, { retry: { ...retry, delay: 20 } }))(
				sample,
			).execute();
			expect(performance.now() - started).toBeGreaterThanOrEqual(35);
		});

		test("runs that step only, and binds its name once it succeeds (#361)", async () => {
			const before = flaky([]);
			const { fn } = flaky([down()], "second");
			const Case = stepsCase({
				response: Text,
				steps: [
					{ run: "before", fn: before.fn },
					{ run: "ask", fn, as: "text", retry },
					{ return: { text: "$text" } },
				],
			});
			expect(await new Case(sample).execute()).toEqual({ text: "second" });
			expect(before.calls.count).toBe(1);
		});

		test("a failed attempt leaves no events, and those raised before it are kept once (#361)", async () => {
			class Note extends entityOf(
				blueprintOf((ctx) => ({ text: ctx.string })),
				{ onCreate: () => NoteCreated },
			) {}
			const NoteCreated: EventDefinition = eventOf("note.created", Note);
			const Notes = repositoryOf({
				entity: Note,
				provider: inMemoryProvider(),
				actions: ["create", "delete", "count"],
			});
			const failing = flaky([down()]);
			const Case = stepsCase({
				dependencies: { notes: Notes },
				steps: [
					{ build: Note, values: { text: "kept" }, as: "note" },
					{
						run: "save",
						args: ["$note"],
						fn: async (note: Note, { dependencies }: never) => {
							const { notes } = dependencies as { notes: typeof Notes };
							const other = await notes.create(new Note({ text: "again" }));
							await notes.create(note);
							if (failing.calls.count === 0) {
								await notes.delete(note);
								await notes.delete(other);
							}
							await failing.fn();
						},
						retry,
					},
					{ return: {} },
				],
			});
			const useCase = new Case(sample);
			await useCase.execute();
			expect(failing.calls.count).toBe(2);
			expect(useCase.pullEvents().map((event) => event.name)).toEqual([
				"note.created",
				"note.created",
			]);
		});

		test("in each, every item has its own attempts (#361)", async () => {
			const { fn, calls } = flaky([down(), undefined, down()]);
			const Case = stepsCase({
				steps: [
					{ run: "list", fn: () => [1, 2], as: "list" },
					{
						each: "$list",
						item: "one",
						steps: [
							{ run: "ask", fn, retry: { times: 1, when: ["DirectoryError"] } },
						],
					},
					{ return: {} },
				],
			});
			await new Case(sample).execute();
			expect(calls.count).toBe(4);
		});
	});

	describe("retry in a transaction", () => {
		const retry = { times: 1, when: ["DirectoryError"] };

		/** A command that runs `steps` in a transaction or not. */
		function commandCase(
			steps: (users: { fail: () => Promise<unknown> }) => readonly unknown[],
			transaction: boolean,
			errors: readonly unknown[] = [down()],
		) {
			const provider = inMemoryProvider();
			const Users = repositoryOf({
				entity: User,
				provider,
				actions: ["create", "count", "findMany"],
			});
			const failing = flaky(errors);
			const Case = stepsCase({
				blueprint: Empty,
				dependencies: { users: Users },
				steps: steps({ fail: failing.fn }),
			});
			const Cases = commandOf({
				name: "Cases",
				transaction,
				useCases: { run: Case as never },
			});
			const run = () =>
				(Cases.run as (op: string, input: object) => Promise<unknown>)(
					"run",
					{},
				);
			return { run, Users, calls: failing.calls };
		}
		const saving = (fail: () => Promise<unknown>, email = "a@b.co") => ({
			run: "save",
			fn: async ({ dependencies }: never) => {
				const { users } = dependencies as {
					users: ReturnType<typeof usersRepository>;
				};
				await users.create(new User({ name: "A", email, password: "h" }));
				await fail();
			},
			retry,
		});

		test("what a failed attempt wrote is undone (#361)", async () => {
			const { run, Users } = commandCase(
				({ fail }) => [saving(fail), { return: {} }],
				true,
			);
			await run();
			expect(await Users.count()).toBe(1);
		});

		test("is refused after a write, before the step runs (#361)", async () => {
			const steps = ({ fail }: { fail: () => Promise<unknown> }) => [
				{
					build: User,
					values: { name: "A", email: "c@d.co", password: "h" },
					as: "user",
				},
				{ create: "users", value: "$user" },
				{ run: "ask", fn: fail, retry },
				{ return: {} },
			];
			const within = commandCase(steps, true, []);
			const error = (await failureOf(within.run)) as unknown as {
				name: string;
				details: object;
			};
			expect(error.name).toBe("InvalidUseCaseStep");
			expect(error.details).toMatchObject({
				index: 2,
				code: "retry_unavailable",
			});
			expect(within.calls.count).toBe(0);
			expect(await within.Users.count()).toBe(0);

			const without = commandCase(steps, false);
			await without.run();
			expect(without.calls.count).toBe(2);
		});

		test("is refused after an attempt that wrote, and not after one undone (#361)", async () => {
			const twice = commandCase(
				({ fail }) => [
					saving(fail),
					{ run: "ask", fn: fail, retry },
					{ return: {} },
				],
				true,
				[],
			);
			expect((await failureOf(twice.run)).name).toBe("InvalidUseCaseStep");
			const reads = commandCase(
				({ fail }) => [
					{ find: "users.count", retry },
					{ run: "ask", fn: fail, retry },
					{ return: {} },
				],
				true,
			);
			await reads.run();
			expect(reads.calls.count).toBe(2);
		});
	});

	describe("at declaration", () => {
		const step = (options: object) => () =>
			running(() => "x", options, [Unavailable, UserAlreadyExists as never]);

		test("a catch maps to a class of errors whose message needs no details (#361)", () => {
			const Other = exceptionOf({
				layer: ExceptionLayers.UseCase,
				name: "Other",
				message: "Other.",
			});
			expect(
				invalidStep(step({ catch: { DirectoryError: Other } })),
			).toMatchObject({
				code: "undeclared_error",
				pointer: "/catch/DirectoryError",
			});
			expect(
				invalidStep(step({ catch: { DirectoryError: UserAlreadyExists } })),
			).toMatchObject({
				code: "invalid_step",
				pointer: "/catch/DirectoryError",
			});
			for (const wrong of [
				{},
				[],
				"DirectoryError",
				JSON.parse('{"__proto__":1}'),
			]) {
				expect(invalidStep(step({ catch: wrong })).code).toBe("invalid_step");
			}
		});

		test("a retry is bounded and says for what (#361)", () => {
			const when = ["DirectoryError"];
			for (const [retry, pointer] of [
				[{ times: 0, when }, "/retry/times"],
				[{ times: 11, when }, "/retry/times"],
				[{ times: 1.5, when }, "/retry/times"],
				[{ times: 1, delay: -1, when }, "/retry/delay"],
				[{ times: 1, delay: 10_001, when }, "/retry/delay"],
				[{ times: 1 }, "/retry/when"],
				[{ times: 1, when: [] }, "/retry/when"],
				[{ times: 1, when: [1] }, "/retry/when"],
				[{ times: 1, when, until: 3 }, "/retry/until"],
				[3, "/retry"],
			] as const) {
				expect(invalidStep(step({ retry }))).toMatchObject({
					code: "invalid_step",
					pointer,
				});
			}
			step({ retry: { times: 10, delay: 10_000, when } })();
		});

		test("only steps that call something take them (#361)", () => {
			for (const options of [
				{ catch: { DirectoryError: Unavailable } },
				{ retry: { times: 1, when: ["DirectoryError"] } },
			]) {
				const details = invalidStep(() =>
					stepsCase({
						errors: [Unavailable],
						steps: [{ return: {}, ...options }],
					}),
				);
				expect(details.reason).toContain("A return step has no");
			}
		});
	});

	test("describe() names what a catch maps to, and gives the retry as it is (#361)", () => {
		const Ask = class extends useCaseOf({
			name: "Ask",
			blueprint: Id,
			response: Text,
			errors: [Unavailable, UseCaseEntityConflict],
			strictSteps: true,
			steps: [
				{
					run: "ask",
					fn: async (id: string) => id,
					args: ["$input.id"],
					as: "text",
					catch: {
						DirectoryError: Unavailable,
						TypeError: UseCaseEntityConflict,
					},
					retry: { times: 3, delay: 5, when: ["DirectoryError"] },
				},
				{ return: { text: "$text" } },
			],
		}) {};
		const app = applicationOf({
			name: "app",
			useCases: { Ask },
			exceptions: { Unavailable },
		});
		const { useCases, exceptions } = app.describe();
		expect(useCases.Ask?.implementation).toMatchObject({
			steps: [
				{
					catch: {
						DirectoryError: "Unavailable",
						TypeError: { core: "UseCaseEntityConflict" },
					},
					retry: { times: 3, delay: 5, when: ["DirectoryError"] },
				},
				{},
			],
		});
		expect(Object.keys(exceptions)).toContain("Unavailable");
	});
});
