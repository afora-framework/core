import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { OperationDescriptor } from "../../adapters";
import { serviceOf } from "../../core/use-case/service";
import {
	Delivery,
	deliveriesOf,
	IdempotencyKey,
	idempotencyKeysOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "../../index";
import type { TransferStorage } from "./transfer";

// #665: what an export and an import hold in the less common cases.

const Storage = serviceOf<TransferStorage>("storage");

function memoryFiles() {
	const files = new Map<string, Blob>();
	const storage: TransferStorage = {
		put: async (key, body) => {
			files.set(key, body);
		},
		get: async (key) => files.get(key),
		delete: async (key) => {
			files.delete(key);
		},
		url: async (key) => `https://files.example/${key}`,
	};
	return { files, storage };
}

class Task extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		slug: ctx.slug,
		due: ctx.date,
		status: ctx.string,
		labels: ctx.optionalOf(listOf(ctx.string)),
	})),
	{ name: "Task", derive: { slug: "title" } },
) {}

// The command and the application of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

const context = { userId: "0198a000-0000-7000-8000-000000000001" };
const columns = ["title", "due", "status", "labels"] as const;
const requester = { context: "userId" } as const;

function setUp(inlineRows = 2) {
	const provider = inMemoryProvider();
	const Tasks = repositoryOf({
		entity: Task,
		provider,
		actions: ["create", "findById", "findCursor"],
	});
	const Deliveries = deliveriesOf();
	const Keys = idempotencyKeysOf();
	const files = memoryFiles();
	const exporting = {
		columns: [...columns, "slug"],
		filter: ["status", { key: "due", range: true }],
		orderBy: [{ key: "title" }],
		delimiter: ";",
		inlineRows,
		job: "exportTasks",
		storage: Storage,
		requester,
	};
	const Tasking = commandOf({
		name: "Tasking",
		useCases: (ctx: typeof StdUseCases.context) =>
			({
				import: ctx.import(Tasks, {
					columns,
					delimiter: ";",
					values: {},
					idempotent: true,
					maxIssues: 2,
				} as never),
				export: ctx.export(Tasks, exporting as never),
				exportRun: ctx.exportRun(Tasks, {
					storage: Storage,
					delimiter: ";",
					orderBy: [{ key: "title" }],
					expiresIn: 60,
				} as never),
				status: ctx.transferStatus(Tasks, {
					requester,
					storage: Storage,
				} as never),
			}) as never,
		useCasePlugins: StdUseCases,
	} as never) as never as Loose;
	const app = applicationOf({
		name: "tasks",
		provider,
		entities: { Task, Delivery, IdempotencyKey },
		repositories: { Tasks, Deliveries, Keys },
		commands: { Tasking },
		outputs: { Api: outputOf({ name: "Api", commands: [Tasking] }) },
		services: { storage: () => files.storage },
		delivery: { repository: Deliveries },
		idempotency: { repository: Keys },
		jobs: { exportTasks: { run: "Tasking.exportRun" } },
	} as never) as never as Loose;
	const run = (name: string, input: object) =>
		app.commands.Tasking.run(name, input, { context });
	return { app, run, files: files.files };
}

const HEADER = "title;due;status;labels";
const file = (...rows: string[]) => [HEADER, ...rows, ""].join("\r\n");

afterEach(() => setSystemTime());

describe("files (#665)", () => {
	test("derived keys, lists, dates and another delimiter go both ways (#665)", async () => {
		const { run } = setUp(10);
		const content = file('Buy tea;2026-01-02;open;"[""a;b""]"');
		expect(await run("import", { content })).toMatchObject({ stored: 1 });
		const out = await run("export", {});
		expect(out.content).toBe(
			`﻿${HEADER};slug\r\nBuy tea;2026-01-02;open;"[""a;b""]";buy-tea\r\n`,
		);
	});

	test("a job filters by the values the call gave, dates among them (#665)", async () => {
		const { app, run, files } = setUp(1);
		await run("import", {
			content: file(
				"a;2026-01-01;open;",
				"b;2026-02-01;open;",
				"c;2026-03-01;open;",
				"d;2026-03-01;done;",
			),
		});
		const asked = await run("export", {
			status: "open",
			"due.gte": "2026-02-01",
		});
		expect(asked.status).toBe("queued");
		await app.deliveries.drain();
		expect(await run("status", { id: asked.id })).toMatchObject({
			status: "done",
			rows: 2,
		});
		const text = await (files.get(`transfers/${asked.id}/file`) as Blob).text();
		expect(text).toContain("\r\nb;");
		expect(text).toContain("\r\nc;");
		expect(text).not.toContain("\r\na;");
		expect(text).not.toContain("\r\nd;");
	});

	test("past its time the file is removed and no link is given (#665)", async () => {
		const { app, run, files } = setUp(1);
		await run("import", {
			content: file("a;2026-01-01;open;", "b;2026-01-01;open;"),
		});
		const asked = await run("export", {});
		await app.deliveries.drain();
		setSystemTime(new Date(Date.now() + 61_000));
		const answer = await run("status", { id: asked.id });
		expect(answer.status).toBe("expired");
		expect(answer.url).toBeUndefined();
		expect(files.has(`transfers/${asked.id}/file`)).toBe(false);
	});

	test("the list of issues is cut at its limit, and says so (#665)", async () => {
		const { run } = setUp();
		const report = await run("import", {
			content: file("a;x;open;", "b;x;open;", "c;x;open;"),
		});
		expect(report).toMatchObject({ failed: 3, truncated: true });
		expect(report.issues).toHaveLength(2);
	});

	test("the same idempotency key stores the rows once (#665)", async () => {
		const { app } = setUp(10);
		const operation = (
			app.outputs.Api.operations as readonly OperationDescriptor[]
		).find(({ id }) => id === "Tasking.import") as OperationDescriptor;
		const call = () =>
			operation.invoke({ content: file("a;2026-01-01;open;") }, {
				idempotencyKey: "a-key-of-this-test-0001",
				context,
			} as never);
		await call();
		await call();
		expect((await app.repositories.Tasks.findCursor({})).items).toHaveLength(1);
	});

	test("an encrypted key is never a column of an export (#665)", () => {
		class Vault extends entityOf(
			blueprintOf((ctx) => ({ note: ctx.string })),
			{ name: "Vault", encrypted: ["note"] },
		) {}
		const Vaults = repositoryOf({ entity: Vault, actions: ["findCursor"] });
		expect(() =>
			StdUseCases.context.export(Vaults, { columns: ["note"] }),
		).toThrow("encrypted");
	});

	test("over an entity of the formula ownable, no file says the owner (#665)", () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ name: "Owned", formulas: (ctx) => [ctx.ownable] },
		) {}
		const Notes = repositoryOf({ entity: Note, actions: ["create"] });
		expect(() =>
			StdUseCases.context.import(Notes, { columns: ["title", "ownerId"] }),
		).toThrow("ownable");
		// The formula gives the owner, as it does to the create of a resource.
		const Import = StdUseCases.context.import(Notes, { columns: ["title"] });
		expect(
			Object.keys(
				(Import as { context?: { properties: object } }).context?.properties ??
					{},
			),
		).toContain("userId");
		expect(() =>
			StdUseCases.context.import(Notes, {
				columns: ["title"],
				owner: { context: "actorId" },
			}),
		).toThrow("given otherwise");
	});

	test("no import goes around the use cases of a team (#665)", () => {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ note: ctx.string })),
			{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
		) {}
		const Members = repositoryOf({
			entity: Member,
			scope: { key: "teamId", context: "teamId" },
			actions: ["create", "findById"],
		});
		expect(() =>
			StdUseCases.context.import(Members, { columns: ["note"] }),
		).toThrow("teamMember");
	});
});
