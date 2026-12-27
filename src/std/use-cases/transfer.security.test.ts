import { describe, expect, test } from "bun:test";
import { serviceOf } from "../../core/use-case/service";
import {
	Delivery,
	deliveriesOf,
	formulaOf,
	TRANSFER_TAKES,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "../../index";
import type { TransferStorage } from "./transfer";

// The command, the application and the formulas of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

const ctx = StdUseCases.context as Loose;
const U1 = "0198a000-0000-7000-8000-000000000001";
const U2 = "0198a000-0000-7000-8000-000000000002";

/** A class of an entity whose formula adds `operations`. */
function guarded(operations: object, required = false): Loose {
	const formula = (formulaOf as Loose)("guarded", { operations });
	return class extends (entityOf as Loose)(
		blueprintOf((c) => ({
			title: c.string,
			authorId: required ? c.id : c.optional.id,
		})),
		{ name: "Note", formulas: [formula] },
	) {};
}

const repository = (Entity: Loose) =>
	(repositoryOf as Loose)({
		entity: Entity,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "findPage", "findCursor"],
	});

/** An application with the use cases `useCases` makes over `Entity`. */
function setUp(Entity: Loose, useCases: (Notes: Loose) => object) {
	const Notes = repository(Entity);
	const Cmd = (commandOf as Loose)({
		name: "Cmd",
		useCases: () => useCases(Notes),
	});
	const app = (applicationOf as Loose)({
		name: "a",
		provider: inMemoryProvider(),
		entities: { Note: Entity },
		repositories: { Notes },
		commands: { Cmd },
	});
	const run = (operation: string, input: object, userId = U1) =>
		app.commands.Cmd.run(operation, input, { context: { userId } });
	const rows = async () => (await app.repositories.Notes.findPage()).items;
	return { run, rows };
}

/** The options `make` says it has, as its refusal of an unknown one lists them. */
function optionsOf(make: Loose): string[] {
	try {
		make(repository(guarded({})), { "~none": 1 });
	} catch (error) {
		const listed = /\(options: ([^)]*)\)/.exec(String(error))?.[1];
		if (listed !== undefined) return listed.split(", ");
	}
	throw new Error("the options were not listed");
}

/** A value of each option, for a formula to give. */
const SOME: Readonly<Record<string, unknown>> = {
	owner: { key: "authorId", context: "userId" },
	omit: ["authorId"],
	values: { authorId: U1 },
	before: () => ({}),
	computed: ["title"],
};

describe("what a formula gives create and list holds for a file (SEC-140)", () => {
	for (const [operation, maker, taker, refused] of [
		[
			"create",
			"create",
			"import",
			["after", "as", "name", "route", "limits", "live"],
		],
		["list", "list", "export", ["maxLimit", "name", "route", "limits", "live"]],
	] as const) {
		const takes = TRANSFER_TAKES[taker];

		test(`each option of ${operation} is taken or refused by ${taker} (SEC-140)`, () => {
			const undecided = optionsOf(ctx[maker]).filter(
				(option) =>
					option !== "access" &&
					!takes.includes(option) &&
					!(refused as readonly string[]).includes(option),
			);
			expect(undecided).toEqual([]);
		});

		test(`${taker} refuses what it cannot take (SEC-140)`, () => {
			for (const option of refused) {
				// `formulaOf` itself refuses those a resource gives.
				expect(() => {
					const Entity = guarded({
						[operation]: { [option]: SOME[option] ?? 1 },
					});
					ctx[taker](repository(Entity), { columns: ["title"] });
				}).toThrow(option);
			}
		});
	}

	test("before refuses the rows it refuses in create (SEC-140)", async () => {
		const Entity = guarded({
			create: {
				before: ({ input }: Loose) => {
					if (input.title === "no") throw new Error("refused");
					return input;
				},
			},
		});
		const { run, rows } = setUp(Entity, (Notes) => ({
			import: ctx.import(Notes, { columns: ["title"] }),
		}));
		await expect(run("import", { content: "title\nno\n" })).rejects.toThrow();
		expect(await rows()).toEqual([]);
	});

	test("owner fills the rows, and no file or listing goes around it (SEC-140)", async () => {
		const owner = { key: "authorId", context: "userId" };
		const Entity = guarded({ create: { owner }, list: { owner } }, true);
		expect(() =>
			ctx.import(repository(Entity), { columns: ["title", "authorId"] }),
		).toThrow("guarded");
		const { run, rows } = setUp(Entity, (Notes) => ({
			import: ctx.import(Notes, { columns: ["title"] }),
			export: ctx.export(Notes, { columns: ["title"] }),
		}));
		await run("import", { content: "title\nmine\n" }, U1);
		await run("import", { content: "title\ntheirs\n" }, U2);
		expect((await rows()).map((row: Loose) => row.authorId).sort()).toEqual([
			U1,
			U2,
		]);
		const file = await run("export", {}, U1);
		expect(file.content).toContain("mine");
		expect(file.content).not.toContain("theirs");
	});

	test("values and computed hold too (SEC-140)", async () => {
		const Entity = guarded({
			create: {
				values: { authorId: U2 },
				computed: ["title"],
				before: () => ({ title: "set" }),
			},
		});
		for (const column of ["authorId", "title"]) {
			expect(() =>
				ctx.import(repository(Entity), { columns: [column] }),
			).toThrow(`column "${column}"`);
		}
	});

	test("an option given otherwise than the formula gives it is refused (SEC-140)", () => {
		const Entity = guarded({
			create: { before: () => ({}) },
			list: { orderBy: [{ key: "title" }] },
		});
		expect(() =>
			ctx.import(repository(Entity), {
				columns: ["title"],
				before: () => ({ title: "x" }),
			}),
		).toThrow("given otherwise");
		expect(() =>
			ctx.export(repository(Entity), {
				columns: ["title"],
				orderBy: [{ key: "createdAt" }],
			}),
		).toThrow("given otherwise");
	});

	test("access of a formula is that of a file with none of its own (SEC-140)", () => {
		const access = { scopes: ["editor"] };
		const Entity = guarded({ create: { access }, list: { access } });
		const Notes = repository(Entity);
		for (const make of [ctx.import, ctx.export]) {
			const UseCase = make(Notes, { columns: ["title"] });
			expect(UseCase.access).toEqual(access);
		}
	});
});

function memoryFiles(): TransferStorage {
	const files = new Map<string, Blob>();
	return {
		put: async (key, body) => {
			files.set(key, body);
		},
		get: async (key) => files.get(key),
		delete: async (key) => {
			files.delete(key);
		},
		url: async () => undefined,
	};
}

describe("who reads a transfer with an owner (SEC-142)", () => {
	test("the owner of the call that asked, and no other (SEC-142)", async () => {
		const Entity = class extends entityOf(
			blueprintOf((c) => ({ title: c.string, teamId: c.id })),
			{ name: "Note" },
		) {};
		const Storage = serviceOf<TransferStorage>("storage");
		const Deliveries = deliveriesOf();
		const Notes = repository(Entity);
		const owner = { key: "teamId", context: "teamId" };
		const requester = { context: "userId" };
		const shared = { owner, requester, storage: Storage };
		const files = memoryFiles();
		const Cmd = (commandOf as Loose)({
			name: "Cmd",
			useCases: () => ({
				create: ctx.create(Notes, { owner }),
				export: ctx.export(Notes, {
					...shared,
					columns: ["title"],
					inlineRows: 1,
					job: "exportNotes",
				}),
				exportRun: ctx.exportRun(Notes, { storage: Storage }),
				status: ctx.transferStatus(Notes, shared),
			}),
		});
		const app = (applicationOf as Loose)({
			name: "a",
			provider: inMemoryProvider(),
			entities: { Note: Entity, Delivery },
			repositories: { Notes, Deliveries },
			commands: { Cmd },
			delivery: { repository: Deliveries },
			jobs: { exportNotes: { run: "Cmd.exportRun" } },
			services: { storage: () => files },
		});
		const context = { userId: U1, teamId: U1 };
		const run = (operation: string, input: object, known: object = context) =>
			app.commands.Cmd.run(operation, input, { context: known });
		await run("create", { title: "a" }, { teamId: U1 });
		await run("create", { title: "b" }, { teamId: U1 });
		const { id } = await run("export", {});
		await app.deliveries.drain();
		expect(await run("status", { id })).toMatchObject({ status: "done" });
		await expect(
			run("status", { id }, { userId: U1, teamId: U2 }),
		).rejects.toThrow("not found");
		await expect(
			run("status", { id }, { userId: U2, teamId: U1 }),
		).rejects.toThrow("not found");
	});
});

describe("the run of a job in an output", () => {
	test("is served by none (#665)", () => {
		const Entity = class extends entityOf(
			blueprintOf((c) => ({ title: c.string })),
			{ name: "Note" },
		) {};
		const Storage = serviceOf<TransferStorage>("storage");
		const Notes = repository(Entity);
		const requester = { context: "userId" };
		const Cmd = (commandOf as Loose)({
			name: "Cmd",
			useCases: () => ({
				export: ctx.export(Notes, { columns: ["title"] }),
				exportRun: ctx.exportRun(Notes, { storage: Storage }),
				import: ctx.import(Notes, { columns: ["title"] }),
				importRun: ctx.importRun(Notes, {
					columns: ["title"],
					storage: Storage,
				}),
				status: ctx.transferStatus(Notes, { requester, storage: Storage }),
			}),
		});
		const app = (applicationOf as Loose)({
			name: "a",
			provider: inMemoryProvider(),
			entities: { Note: Entity },
			repositories: { Notes },
			commands: { Cmd },
			outputs: { Api: (outputOf as Loose)({ name: "Api", commands: [Cmd] }) },
			services: { storage: () => memoryFiles() },
		});
		expect(
			app.outputs.Api.operations.map((operation: Loose) => operation.id),
		).toEqual(["Cmd.export", "Cmd.import", "Cmd.status"]);
	});
});

describe("a value nested too deeply in a file (SEC-143)", () => {
	const Entity = class extends entityOf(
		blueprintOf((c) => ({ title: c.string, data: c.json })),
		{ name: "Note" },
	) {};
	const deep = `${"[".repeat(60_000)}${"]".repeat(60_000)}`;
	const options = { maxCellLength: 200_000 };

	for (const [column, content] of [
		["title", `{"title":"a"}\n{"title":${deep}}\n`],
		["data", `{"data":1}\n{"data":${deep}}\n`],
	] as const) {
		const format = "jsonl";
		test(`is a refused file with its line, in ${format} ${column} (SEC-143)`, async () => {
			const { run, rows } = setUp(Entity, (Notes) => ({
				import: ctx.import(Notes, { ...options, format, columns: [column] }),
			}));
			await expect(run("import", { content })).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
				message: expect.stringContaining("row 2: a value is nested too deeply"),
			});
			expect(await rows()).toEqual([]);
		});
	}

	test("is a refused file in a cell of JSON of a CSV (SEC-143)", async () => {
		const Listed = class extends entityOf(
			blueprintOf((c) => ({ tags: c.listOf(c.string) })),
			{ name: "Note" },
		) {};
		const { run } = setUp(Listed, (Notes) => ({
			import: ctx.import(Notes, { ...options, columns: ["tags"] }),
		}));
		await expect(
			run("import", { content: `tags\r\n"${deep}"\r\n` }),
		).rejects.toMatchObject({
			name: "InvalidUseCaseInput",
			message: expect.stringContaining("row 2: a value is nested too deeply"),
		});
	});
});
