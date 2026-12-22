import { afterEach, describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../../adapters";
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
	memoryTracer,
	publishEvents,
	repositoryOf,
	resetApplication,
} from "../../../index";
import { memoryPublisher } from "../../../testing";
import { resetChanges } from "../../record/changes";
import {
	Empty,
	invalidStep,
	RUNNERS,
	sample,
	User,
	usersRepository,
} from "./steps.fixtures";

afterEach(() => resetApplication());

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "secret-in-the-message",
});
const Text = blueprintOf((ctx) => ({ text: ctx.string }));
const refuse = () => {
	throw new Refused({ source: "test" });
};
const boom = (error: unknown) => () => {
	throw error;
};

const failureOf = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		return error as Error & { details?: Record<string, unknown> };
	}
	throw new Error("Expected a failure.");
};

describe.each(RUNNERS)("try, on %s", (_, runner) => {
	const { stepsCase } = runner;
	const useCaseOf = runner.useCaseOf as typeof declareUseCase;
	const run = (steps: readonly unknown[], input: object = sample) =>
		new (stepsCase({ response: Text, steps }))(input).execute();
	const answer = (text: unknown) => ({ return: { text } });

	test("goes on after the list when it does not fail (#607)", async () => {
		const result = await run([
			{
				try: [{ run: "ask", fn: () => "asked", as: "text" }],
				catch: [{ steps: [answer("failed")] }],
			},
			answer("$text"),
		]);
		expect(result).toEqual({ text: "asked" });
	});

	test("an error is matched by its name, as catch and retry know it (#607)", async () => {
		for (const [error, on] of [
			[new Refused({ source: "x" }), "Refused"],
			[new TypeError("x"), "TypeError"],
			[new TypeError("x"), "UnexpectedError"],
			["a text", "UnexpectedError"],
		] as const) {
			const result = await run([
				{
					try: [{ run: "ask", fn: boom(error) }, answer("tried")],
					catch: [
						{ on: ["Other"], steps: [answer("other")] },
						{ on: ["Another", on], steps: [answer("matched")] },
						{ steps: [answer("any")] },
					],
				},
			]);
			expect(result).toEqual({ text: "matched" });
		}
	});

	test("an error is matched by a condition, with on or alone (#607)", async () => {
		const steps = [
			{
				try: [{ run: "ask", fn: refuse }],
				catch: [
					{
						on: ["Refused"],
						when: { eq: ["$input.name", "first"] },
						steps: [answer("first")],
					},
					{
						when: { eq: ["$input.name", "second"] },
						steps: [answer("second")],
					},
					{ on: ["Refused"], steps: [answer("rest")] },
				],
			},
			answer("after"),
		];
		for (const [name, text] of [
			["first", "first"],
			["second", "second"],
			["third", "rest"],
		]) {
			expect(await run(steps, { ...sample, name })).toEqual({ text });
		}
	});

	test("an error that no entry is for passes through unchanged (#607)", async () => {
		const original = new Refused({ source: "test" });
		const error = await failureOf(() =>
			run([
				{
					try: [{ run: "ask", fn: boom(original) }],
					catch: [
						{ on: ["Other"], steps: [] },
						{ when: { eq: [1, 2] }, steps: [] },
					],
				},
				answer("after"),
			]),
		);
		expect((error as typeof original).origin).toBe(original);
		expect(error.name).toBe("Refused");
	});

	test("an error of the steps of a catch passes through, and an outer try may handle it (#607)", async () => {
		const failing = {
			try: [{ run: "ask", fn: refuse }],
			catch: [
				{
					on: ["Refused"],
					steps: [{ run: "fails", fn: boom(new RangeError("in catch")) }],
				},
				{ steps: [answer("never")] },
			],
		};
		const error = await failureOf(() => run([failing, answer("after")]));
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toBe("in catch");
		expect(
			await run([
				{
					try: [failing],
					catch: [{ on: ["RangeError"], steps: [answer("outer")] }],
				},
				answer("after"),
			]),
		).toEqual({ text: "outer" });
	});

	test("an early return ends the use case, in the list and in a catch (#607)", async () => {
		const steps = (when: boolean) => [
			{
				try: [
					{ when: { eq: ["$input.name", "early"] }, ...answer("tried") },
					{ run: "ask", fn: refuse },
				],
				catch: [
					{
						steps: [
							{ when: { eq: [when, true] }, ...answer("caught") },
							{ run: "more", fn: () => "x" },
						],
					},
				],
			},
			answer("after"),
		];
		expect(await run(steps(true), { ...sample, name: "early" })).toEqual({
			text: "tried",
		});
		expect(await run(steps(true))).toEqual({ text: "caught" });
		expect(await run(steps(false))).toEqual({ text: "after" });
	});

	test("as gives the name of the error and never its message (#607)", async () => {
		const seen: unknown[] = [];
		for (const error of [
			new Refused({ source: "x", details: { secret: 1 } as never }),
			new TypeError("secret"),
			{ secret: 1 },
		]) {
			await run([
				{
					try: [{ run: "ask", fn: boom(error) }],
					catch: [
						{
							as: "error",
							steps: [
								{
									run: "see",
									fn: (given: unknown) => seen.push(given),
									args: ["$error"],
								},
							],
						},
					],
				},
				answer("after"),
			]);
		}
		expect(seen).toEqual([
			{ name: "Refused" },
			{ name: "TypeError" },
			{ name: "UnexpectedError" },
		]);
	});

	test("a name is in scope after the step when every way through binds it (#607)", async () => {
		const step = (fn: () => unknown) => ({
			try: [{ run: "ask", fn, as: "text" }],
			catch: [
				{
					on: ["Refused"],
					as: "error",
					steps: [{ run: "other", fn: () => "default", as: "text" }],
				},
				{ on: ["TypeError"], steps: [answer("ended")] },
			],
		});
		expect(await run([step(refuse), answer("$text")])).toEqual({
			text: "default",
		});
		expect(await run([step(() => "asked"), answer("$text")])).toEqual({
			text: "asked",
		});
		expect(
			await run([step(boom(new TypeError("x"))), answer("$text")]),
		).toEqual({ text: "ended" });
		const part = {
			try: [{ run: "ask", fn: () => "x", as: "text" }],
			catch: [{ as: "error", steps: [] }],
		};
		for (const [steps, name] of [
			[[part, answer("$text")], "text"],
			[[part, answer("$error.name")], "error"],
			[[{ ...step(refuse), when: { eq: [1, 1] } }, answer("$text")], "text"],
			[
				[{ ...part, catch: [{ steps: [answer("$text")] }] }, answer("after")],
				"text",
			],
		] as const) {
			expect(
				invalidStep(() => stepsCase({ response: Text, steps })),
			).toMatchObject({
				code: "unbound_reference",
				reason: expect.stringContaining(`uses "${name}"`),
			});
		}
	});

	test("a when that does not hold skips it whole (#607)", async () => {
		expect(
			await run([
				{
					when: { eq: [1, 2] },
					try: [{ run: "ask", fn: refuse }],
					catch: [{ steps: [answer("caught")] }],
				},
				answer("after"),
			]),
		).toEqual({ text: "after" });
	});

	test("a retry in the list runs before the catch does (#607)", async () => {
		let calls = 0;
		const result = await run([
			{
				try: [
					{
						run: "ask",
						fn: () => {
							calls++;
							refuse();
						},
						retry: { times: 2, when: ["Refused"] },
					},
				],
				catch: [{ steps: [answer("caught")] }],
			},
			answer("after"),
		]);
		expect([result, calls]).toEqual([{ text: "caught" }, 3]);
	});

	test("in each, an item that fails does not stop the others (#607)", async () => {
		const seen: string[] = [];
		await run([
			{ run: "list", fn: () => ["a", "b", "c"], as: "list" },
			{
				each: "$list",
				item: "one",
				steps: [
					{
						try: [
							{
								run: "ask",
								fn: (one: string) => (one === "b" ? refuse() : seen.push(one)),
								args: ["$one"],
							},
						],
						catch: [
							{
								as: "error",
								steps: [
									{
										run: "note",
										fn: (one: string, name: string) =>
											seen.push(`${one}:${name}`),
										args: ["$one", "$error.name"],
									},
								],
							},
						],
					},
				],
			},
			answer("after"),
		]);
		expect(seen).toEqual(["a", "b:Refused", "c"]);
	});

	test("what says that a step cannot run is not handled (#607)", async () => {
		const error = await failureOf(() =>
			run([
				{
					try: [
						{
							each: "$input.name",
							item: "one",
							steps: [{ run: "x", fn: refuse }],
						},
					],
					catch: [{ steps: [] }],
				},
				answer("after"),
			]),
		);
		expect(error.name).toBe("InvalidUseCaseStep");
		expect(error.details).toMatchObject({ index: 0, pointer: "/try/0" });
	});

	describe("what the list wrote", () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ text: ctx.string })),
			{ onCreate: () => NoteCreated },
		) {}
		const NoteCreated: EventDefinition = eventOf("note.created", Note);

		/** A command that runs `steps`, over notes and with a bus. */
		function noting(
			steps: readonly unknown[],
			transaction: boolean,
			provider: IRepositoryProvider = inMemoryProvider(),
		) {
			const Notes = repositoryOf({
				entity: Note,
				provider,
				actions: ["create", "count", "findMany"],
			});
			const Child = stepsCase({
				...{ name: "Child" },
				blueprint: Text,
				dependencies: { notes: Notes },
				steps: [
					{ create: "notes", value: { text: "$input.text" } },
					{ run: "ask", fn: refuse },
					{ return: {} },
				],
			});
			const Case = stepsCase({
				blueprint: Empty,
				response: Text,
				dependencies: { notes: Notes, child: Child },
				steps,
			});
			const Cases = commandOf({
				name: "Cases",
				transaction,
				events: publishEvents({ publisher: "bus", topic: "notes" }),
				useCases: { run: Case as never },
			});
			const bus = memoryPublisher();
			const app = applicationOf({
				name: "notes",
				entities: { Note },
				repositories: { Notes },
				useCases: { Case: Case as never, Child: Child as never },
				commands: { Cases },
				publishers: { bus },
			});
			return {
				run: () =>
					(app.commands.Cases.run as (op: string, input: object) => unknown)(
						"run",
						{},
					) as Promise<unknown>,
				texts: async () =>
					(await Notes.findMany()).map(({ text }) => text).sort(),
				events: () => bus.published.length,
			};
		}
		const create = (text: string) => ({ create: "notes", value: { text } });
		const failing = (after: readonly unknown[] = []) => [
			create("before"),
			{
				try: [create("tried"), { call: "child", input: { text: "child" } }],
				catch: [{ on: ["Refused"], steps: [create("caught"), ...after] }],
			},
			create("after"),
			answer("done"),
		];

		test("is undone with its events in a transaction, after a write too (#607)", async () => {
			const notes = noting(failing(), true);
			expect(await notes.run()).toEqual({ text: "done" });
			expect(await notes.texts()).toEqual(["after", "before", "caught"]);
			expect(notes.events()).toBe(3);
		});

		test("stays with its events without a transaction (#607)", async () => {
			const notes = noting(failing(), false);
			await notes.run();
			expect(await notes.texts()).toEqual([
				"after",
				"before",
				"caught",
				"child",
				"tried",
			]);
			expect(notes.events()).toBe(5);
		});

		test("is kept by an early return, in the list and in a catch (#607)", async () => {
			const early = noting(
				[
					{
						try: [create("tried"), answer("early")],
						catch: [{ steps: [] }],
					},
					create("after"),
					answer("done"),
				],
				true,
			);
			expect(await early.run()).toEqual({ text: "early" });
			expect(await early.texts()).toEqual(["tried"]);
			resetApplication();
			const caught = noting(failing([answer("caught")]), true);
			expect(await caught.run()).toEqual({ text: "caught" });
			expect(await caught.texts()).toEqual(["before", "caught"]);
			expect(caught.events()).toBe(2);
		});

		test("a list whose writes cannot be kept did not return (#607)", async () => {
			const provider = inMemoryProvider();
			/** Its nested transactions fail once their work is done. */
			const breaking = (inner: IRepositoryProvider): IRepositoryProvider => ({
				...inner,
				transaction: (work) =>
					(inner.transaction as NonNullable<typeof inner.transaction>)(
						async (nested) => {
							await work(nested);
							throw new RangeError("not kept");
						},
					),
			});
			const notes = noting(
				[
					{
						try: [create("tried"), answer("early")],
						catch: [{ on: ["RangeError"], steps: [create("caught")] }],
					},
					answer("done"),
				],
				true,
				{
					...provider,
					transaction: (work) =>
						(provider.transaction as NonNullable<typeof provider.transaction>)(
							(scoped) => work(breaking(scoped)),
						),
				},
			);
			expect(await notes.run()).toEqual({ text: "done" });
			expect(await notes.texts()).toEqual(["caught"]);
		});

		test("a provider with no transaction inside another refuses it, before it runs (#607)", async () => {
			const provider = inMemoryProvider();
			const flat = {
				...provider,
				transaction: (work: (scoped: IRepositoryProvider) => unknown) =>
					(provider.transaction as NonNullable<typeof provider.transaction>)(
						async (scoped) =>
							(await work({
								...scoped,
								transaction: undefined,
							} as never)) as never,
					),
			} as IRepositoryProvider;
			const notes = noting(failing(), true, flat);
			expect((await failureOf(notes.run)).details).toMatchObject({
				index: 1,
				code: "try_unavailable",
			});
			expect(await notes.texts()).toEqual([]);
		});

		test("a retry in the list is refused after a write before it (#607)", async () => {
			const retried = {
				run: "ask",
				fn: () => "x",
				retry: { times: 1, when: ["Refused"] },
			};
			const steps = [
				create("before"),
				{ try: [retried], catch: [{ steps: [] }] },
				answer("done"),
			];
			expect((await failureOf(noting(steps, true).run)).details).toMatchObject({
				code: "retry_unavailable",
				pointer: "/try/0",
			});
		});
	});

	describe.each([
		["versioned", true],
		["unversioned", false],
	])("an entity from before the list, %s", (_, versioned) => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ versioned, change: ["title"], onUpdate: () => DocUpdated },
		) {}
		const DocUpdated: EventDefinition = eventOf("doc.updated", Doc);

		/** Runs `steps` over a stored doc, bound to `doc` and in the list `all`. */
		async function editing(steps: readonly unknown[], transaction = true) {
			const Docs = repositoryOf({
				entity: Doc,
				provider: inMemoryProvider(),
				actions: [
					"create",
					"findById",
					"findMany",
					"update",
					"patch",
					"delete",
				],
			});
			const Edit = stepsCase({
				blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
				response: Text,
				dependencies: { docs: Docs },
				steps: [
					{ find: "docs.findMany", as: "all" },
					{
						run: "first",
						fn: ([doc]: Doc[]) => doc,
						args: ["$all"],
						as: "doc",
					},
					...steps,
					answer("done"),
				],
			});
			const bus = memoryPublisher();
			const app = applicationOf({
				name: "docs",
				entities: { Doc },
				repositories: { Docs },
				useCases: { Case: Edit as never },
				commands: {
					Editing: commandOf({
						name: "Editing",
						transaction,
						events: publishEvents({ publisher: "bus", topic: "docs" }),
						useCases: { run: Edit as never },
					}),
				},
				publishers: { bus },
			});
			const { id } = await Docs.create(new Doc({ title: "stored" }));
			const run = app.commands.Editing.run as (
				op: string,
				input: object,
			) => Promise<unknown>;
			await run("run", { id });
			const [doc] = await Docs.findMany();
			return {
				title: doc?.title,
				version: (doc as { version?: number } | undefined)?.version,
				events: bus.published.length,
			};
		}
		const title = (value: string) => ({ change: "$doc", key: "title", value });
		const update = { update: "docs", value: "$doc" };
		const fail = { run: "fail", fn: refuse };
		const v = (version: number) => (versioned ? version : undefined);

		test("is as its row once the list is undone: values, version and events (#607)", async () => {
			const result = await editing([
				title("before"),
				{
					try: [title("tried"), update, title("again"), fail],
					catch: [{ steps: [update] }],
				},
			]);
			expect(result).toEqual({ title: "before", version: v(2), events: 1 });
		});

		test("is as its row once a patch and a change of several keys are undone (#607, #608, #357)", async () => {
			const result = await editing([
				{
					try: [
						{ patch: "docs", id: "$doc.id", set: { title: "patched" } },
						{ change: "$doc", keys: ["title"], from: { title: "tried" } },
						fail,
					],
					catch: [{ steps: [] }],
				},
				update,
			]);
			expect(result).toEqual({ title: "stored", version: v(2), events: 0 });
		});

		test("is not deleted once the list is undone (#607)", async () => {
			const result = await editing([
				{
					try: [{ delete: "docs", value: "$doc" }, fail],
					catch: [{ steps: [title("alive"), update] }],
				},
			]);
			expect(result).toEqual({ title: "alive", version: v(2), events: 1 });
		});

		test("is put back by each list that is undone, to what it was at its start (#607)", async () => {
			const result = await editing([
				{
					try: [
						title("outer"),
						update,
						{
							try: [title("inner"), update, fail],
							catch: [{ steps: [update] }],
						},
						{ ...fail, run: "failAgain" },
					],
					catch: [{ steps: [title("caught"), update] }],
				},
			]);
			expect(result).toEqual({ title: "caught", version: v(2), events: 1 });
		});

		test("is put back in each item of an each, and in a list that holds it (#607)", async () => {
			const result = await editing([
				{
					each: "$all",
					item: "one",
					steps: [
						{
							try: [
								{ change: "$one", key: "title", value: "tried" },
								{ update: "docs", value: "$one" },
								fail,
							],
							catch: [{ steps: [] }],
						},
					],
				},
				update,
			]);
			expect(result).toEqual({ title: "stored", version: v(2), events: 0 });
		});

		test("is put back between the attempts of a retry (#607)", async () => {
			let attempts = 0;
			const result = await editing([
				{
					run: "edit",
					fn: (doc: Doc) => {
						doc.change.title(`${doc.title}+`);
						if (++attempts < 3) refuse();
					},
					args: ["$doc"],
					retry: { times: 2, when: ["Refused"] },
				},
				update,
			]);
			expect(result).toEqual({ title: "stored+", version: v(2), events: 1 });
		});

		test("stays as the list left it without a transaction, as its row does (#607)", async () => {
			const result = await editing(
				[
					{
						try: [title("tried"), update, fail],
						catch: [{ steps: [update] }],
					},
				],
				false,
			);
			expect(result).toEqual({ title: "tried", version: v(3), events: 1 });
		});
	});

	describe("the entities a list changed, wherever they are held", () => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{
				versioned: true,
				change: ["title"],
				onCreate: () => DocCreated,
				onUpdate: () => DocUpdated,
			},
		) {}
		const DocCreated: EventDefinition = eventOf("doc.created", Doc);
		const DocUpdated: EventDefinition = eventOf("doc.updated", Doc);
		/** Keeps an entity where nothing that walks plain values finds it. */
		class Holder {
			constructor(readonly doc: Doc) {}
		}
		const docsRepository = () =>
			repositoryOf({
				entity: Doc,
				provider: inMemoryProvider(),
				actions: ["create", "findById", "findMany", "update"],
			});
		type Docs = ReturnType<typeof docsRepository>;
		type Reach = { readonly dependencies: { readonly docs: Docs } };
		const fail = { run: "fail", fn: refuse };

		/** Runs `steps` in a transaction; `docs` is its repository. */
		const running = (docs: Docs, steps: readonly unknown[]) => {
			const Edit = stepsCase({
				blueprint: blueprintOf((ctx) => ({ id: ctx.optional.string })),
				response: Text,
				dependencies: { docs },
				steps: [...steps, answer("done")],
			});
			const Editing = commandOf({
				name: "Editing",
				transaction: true,
				useCases: { run: Edit as never },
			});
			const run = Editing.run as (
				op: string,
				input: object,
			) => Promise<unknown>;
			return (id?: string) => run("run", id === undefined ? {} : { id });
		};
		const hold = {
			run: "hold",
			fn: async (id: string, { dependencies }: Reach) =>
				new Holder((await dependencies.docs.findById(id)) as Doc),
			args: ["$input.id"],
			as: "held",
		};
		const edit = (name: string, title: string, saved = true) => ({
			run: name,
			fn: async ({ doc }: Holder, { dependencies }: Reach) => {
				doc.change.title(title);
				if (saved) await dependencies.docs.update(doc);
			},
			args: ["$held"],
		});

		test("one held by an instance of a class is put back (#607)", async () => {
			const docs = docsRepository();
			const { id } = await docs.create(new Doc({ title: "stored" }));
			let title: string | undefined;
			await running(docs, [
				hold,
				{
					try: [edit("edit", "tried"), fail],
					catch: [
						{
							steps: [
								{
									run: "read",
									fn: ({ doc }: Holder) => {
										title = doc.title;
									},
									args: ["$held"],
								},
								edit("again", "caught"),
							],
						},
					],
				},
			])(id);
			expect(title).toBe("stored");
			expect(await docs.findById(id)).toMatchObject({
				title: "caught",
				version: 2,
			});
		});

		test("one a list inside changed without failing is put back by the list around it (#607)", async () => {
			const docs = docsRepository();
			const { id } = await docs.create(new Doc({ title: "stored" }));
			await running(docs, [
				hold,
				{
					try: [
						{ try: [edit("inner", "inner")], catch: [{ steps: [] }] },
						edit("outer", "outer", false),
						fail,
					],
					catch: [{ steps: [edit("again", "caught")] }],
				},
			])(id);
			expect(await docs.findById(id)).toMatchObject({
				title: "caught",
				version: 2,
			});
		});

		test("one built or read in the list is as it was then, with its events (#607)", async () => {
			const docs = docsRepository();
			const { id } = await docs.create(new Doc({ title: "stored" }));
			const kept: Doc[] = [];
			await running(docs, [
				{
					try: [
						{
							run: "make",
							fn: async (key: string, { dependencies }: Reach) => {
								const made = new Doc({ title: "made" });
								const read = (await dependencies.docs.findById(key)) as Doc;
								kept.push(made, read);
								await dependencies.docs.create(made);
								read.change.title("tried");
								await dependencies.docs.update(read);
							},
							args: ["$input.id"],
						},
						fail,
					],
					catch: [{ steps: [] }],
				},
			])(id);
			const [made, read] = kept as [Doc, Doc];
			expect(await docs.findMany()).toHaveLength(1);
			expect(made.pullEvents().map(({ name }) => name)).toEqual([
				"doc.created",
			]);
			expect(read).toMatchObject({ title: "stored", version: 1 });
			expect(read.pullEvents()).toEqual([]);
		});

		test("what another call changes meanwhile stays (#607)", async () => {
			const docs = docsRepository();
			const others = docsRepository();
			const { id } = await docs.create(new Doc({ title: "stored" }));
			const other = await others.create(new Doc({ title: "other" }));
			let title: string | undefined;
			const started = Promise.withResolvers<void>();
			const changed = Promise.withResolvers<void>();
			const failing = running(docs, [
				hold,
				{
					try: [
						edit("edit", "tried"),
						{
							run: "wait",
							fn: async () => {
								started.resolve();
								await changed.promise;
							},
						},
						fail,
					],
					catch: [{ steps: [edit("again", "caught")] }],
				},
			])(id);
			await started.promise;
			await running(others, [
				hold,
				{
					try: [
						edit("edit", "changed"),
						{
							run: "wait",
							fn: async ({ doc }: Holder) => {
								changed.resolve();
								await failing;
								title = doc.title;
							},
							args: ["$held"],
						},
					],
					catch: [{ steps: [] }],
				},
			])(other.id);
			expect(title).toBe("changed");
			expect(await docs.findById(id)).toMatchObject({ title: "caught" });
			expect(await others.findById(other.id)).toMatchObject({
				title: "changed",
			});
		});

		test("a list in an each does not read again what is in scope (#607)", async () => {
			/** How many items of a list of `size` in scope a `try` per item reads. */
			const reads = async (size: number): Promise<number> => {
				let count = 0;
				const items = Array.from(
					{ length: size },
					(_, index) => new Doc({ title: `${index}` }),
				);
				const counted = new Proxy(items, {
					get(target, key, receiver) {
						if (typeof key === "string" && /^\d+$/.test(key)) count++;
						return Reflect.get(target, key, receiver);
					},
				});
				await running(docsRepository(), [
					{ run: "all", fn: () => counted, as: "all" },
					{
						each: "$all",
						item: "one",
						steps: [
							{
								try: [{ change: "$one", key: "title", value: "tried" }, fail],
								catch: [{ steps: [] }],
							},
						],
					},
				])();
				expect(items.map(({ title }) => title)).toEqual(
					items.map((_, index) => `${index}`),
				);
				return count;
			};
			const some = await reads(20);
			expect(some).toBeGreaterThan(0);
			expect(await reads(200)).toBe(some * 10);
		});

		test("without AsyncLocalStorage, those in scope are put back (#607)", async () => {
			resetChanges({ asyncContext: false });
			try {
				const docs = docsRepository();
				const { id } = await docs.create(new Doc({ title: "stored" }));
				await running(docs, [
					{ find: "docs.findById", args: ["$input.id"], as: "doc" },
					{
						try: [
							{ change: "$doc", key: "title", value: "tried" },
							{ update: "docs", value: "$doc" },
							fail,
						],
						catch: [{ steps: [{ update: "docs", value: "$doc" }] }],
					},
				])(id);
				expect(await docs.findById(id)).toMatchObject({
					title: "stored",
					version: 2,
				});
			} finally {
				resetChanges();
			}
		});
	});

	test("an error whose name is not a text is an UnexpectedError (#607)", async () => {
		const odd = Object.assign(new Error("x"), { name: 7 });
		const result = await run([
			{
				try: [{ run: "ask", fn: boom(odd) }],
				catch: [
					{
						on: ["UnexpectedError"],
						as: "error",
						steps: [answer("$error.name")],
					},
				],
			},
			answer("not reached"),
		]);
		expect(result).toEqual({ text: "UnexpectedError" });
	});

	test("the trace shows the error that was handled (#607)", async () => {
		const tracer = memoryTracer();
		const Case = class extends useCaseOf({
			name: "Case",
			blueprint: Empty,
			response: Text,
			steps: [
				{
					try: [{ run: "ask", fn: refuse }],
					catch: [{ on: ["Refused"], steps: [{ run: "note", fn: () => 1 }] }],
				},
				{ return: { text: "done" } },
			],
		}) {};
		const Cases = commandOf({ name: "Cases", useCases: { run: Case } });
		const app = applicationOf({
			name: "app",
			commands: { Cases },
			trace: tracer,
		});
		await app.commands.Cases.run("run", {});
		const steps = tracer.spans
			.filter(({ name }) => name.startsWith("step"))
			.map(({ name, status, parent, attributes }) => [
				name,
				status,
				parent?.name,
				attributes["afora.step.position"],
				attributes["afora.step.handled"] ?? attributes["afora.exception.name"],
			]);
		expect(steps).toEqual([
			["step try", "ok", "use-case Case", "0", "Refused"],
			["step ask (run)", "error", "step try", "0/try/0", "Refused"],
			["step note (run)", "ok", "step try", "0/catch/0/steps/0", undefined],
			["step return", "ok", "use-case Case", "1", undefined],
		]);
		expect(JSON.stringify(tracer.spans)).not.toContain("secret");
	});

	test("what is wrong is said at declaration, where it is (#607)", () => {
		const ask = { run: "ask", fn: refuse };
		const details = (step: object) =>
			invalidStep(() =>
				stepsCase({ response: Text, steps: [step, answer("x")] }),
			);
		for (const [step, code, pointer] of [
			[{ try: [], catch: [{ steps: [] }] }, "invalid_step", "/try"],
			[{ try: [ask], catch: [] }, "invalid_step", "/catch"],
			[{ try: [ask], catch: { Refused } }, "invalid_step", "/catch"],
			[{ try: [ask], catch: [1] }, "invalid_step", "/catch/0"],
			[{ try: [ask], catch: [{}] }, "invalid_step", "/catch/0/steps"],
			[
				{ try: [ask], catch: [{ steps: [], error: 1 }] },
				"invalid_step",
				"/catch/0/error",
			],
			[
				{ try: [ask], catch: [{ on: [], steps: [] }] },
				"invalid_step",
				"/catch/0/on",
			],
			[
				{ try: [ask], catch: [{ on: ["InvalidUseCaseStep"], steps: [] }] },
				"invalid_step",
				"/catch/0/on",
			],
			[
				{ try: [ask], catch: [{ steps: [] }, { steps: [] }] },
				"invalid_step",
				"/catch/0",
			],
			[
				{ try: [ask], catch: [{ when: { nope: 1 }, steps: [] }] },
				"invalid_expression",
				"/catch/0/when",
			],
			[
				{ try: [ask], catch: [{ as: "input", steps: [] }] },
				"invalid_step_name",
				"/catch/0/as",
			],
			[
				{ try: [ask], catch: [{ steps: [{ nope: 1 }] }] },
				"unknown_step",
				"/catch/0/steps/0",
			],
			[
				{ try: [{ nope: 1 }], catch: [{ steps: [] }] },
				"unknown_step",
				"/try/0",
			],
			[
				{ try: [answer("a")], catch: [{ steps: [answer("b")] }] },
				"misplaced_return",
				undefined,
			],
		] as const) {
			const found = details(step) as { code: string; pointer?: string };
			expect([found.code, found.pointer]).toEqual([code, pointer] as never);
		}
		expect(details({ try: [ask] }).reason).toContain('needs "catch"');
	});

	test("describe() gives the lists, and the exceptions their steps throw (#607)", () => {
		const Users = usersRepository();
		const Case = class extends useCaseOf({
			name: "Case",
			blueprint: Text,
			response: Text,
			dependencies: { users: Users },
			errors: [Refused],
			strictSteps: true,
			steps: [
				{
					try: [
						{ find: "users.findByEmail", args: ["$input.text"], as: "user" },
						{ ensure: "exists", value: "$user", error: Refused },
					],
					catch: [
						{
							on: ["Refused"],
							as: "error",
							steps: [
								{
									build: User,
									values: { name: "a", email: "a@b.co", password: "x" },
									as: "user",
								},
								{ return: { text: "$error.name" } },
							],
						},
					],
				},
				{ return: { text: "$user.name" } },
			],
		}) {};
		const Cases = commandOf({ name: "Cases", useCases: { run: Case } });
		const app = applicationOf({
			name: "app",
			entities: { User },
			repositories: { Users },
			commands: { Cases },
		});
		const { useCases } = app.describe();
		expect(useCases.Case?.implementation).toEqual({
			kind: "steps",
			steps: [
				{
					try: [
						{ find: "users.findByEmail", args: ["$input.text"], as: "user" },
						{ ensure: "exists", value: "$user", error: "Refused" },
					],
					catch: [
						{
							on: ["Refused"],
							as: "error",
							steps: [
								{
									build: "User",
									values: { name: "a", email: "a@b.co", password: "x" },
									as: "user",
								},
								{ return: { text: "$error.name" } },
							],
						},
					],
				},
				{ return: { text: "$user.name" } },
			],
		} as never);
	});
});

test("strictSteps types the lists and the scope after them (#607)", () => {
	const Users = usersRepository();
	const ask = () => "x";
	const declare = (useCaseOf: typeof declareUseCase) => [
		useCaseOf({
			name: "Right",
			blueprint: Text,
			response: Text,
			dependencies: { users: Users },
			strictSteps: true,
			steps: [
				{
					try: [
						{
							run: "ask",
							fn: (a: string) => a,
							args: ["$input.text"],
							as: "a",
						},
					],
					catch: [
						{
							as: "error",
							steps: [
								{
									run: "b",
									fn: (a: string) => a,
									args: ["$error.name"],
									as: "a",
								},
							],
						},
					],
				},
				{ return: { text: "$a" } },
			],
		}),
		useCaseOf({
			name: "NotBound",
			blueprint: Text,
			response: Text,
			strictSteps: true,
			steps: [
				{
					try: [{ run: "ask", fn: ask, as: "a" }],
					catch: [{ as: "error", steps: [] }],
				},
				// @ts-expect-error: the catch does not bind it
				{ return: { text: "$a" } },
			],
		}),
		useCaseOf({
			name: "ErrorAfter",
			blueprint: Text,
			response: Text,
			strictSteps: true,
			steps: [
				{
					try: [{ return: { text: "x" } }],
					catch: [{ as: "error", steps: [] }],
				},
				// @ts-expect-error: the error is in the steps of its entry only
				{ return: { text: "$error.name" } },
			],
		}),
		useCaseOf({
			name: "NoMessage",
			blueprint: Text,
			response: Text,
			strictSteps: true,
			steps: [
				{
					try: [{ run: "ask", fn: ask, as: "a" }],
					catch: [
						{
							as: "error",
							steps: [
								// @ts-expect-error: the name only
								{ return: { text: "$error.message" } },
							],
						},
					],
				},
				{ return: { text: "$a" } },
			],
		}),
	];
	expect(typeof declare).toBe("function");
});
