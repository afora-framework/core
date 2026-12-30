import { describe, expect, test } from "bun:test";
import { serviceOf } from "../../core/use-case/service";
import { Delivery, deliveriesOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";
import type { TransferStorage } from "./transfer";

// #665: a listing as CSV or JSON Lines, and rows imported by the rules of create.

export function memoryFiles() {
	const files = new Map<string, Blob>();
	const storage: TransferStorage = {
		put: async (key, body) => {
			files.set(key, body);
		},
		get: async (key) => files.get(key),
		delete: async (key) => {
			files.delete(key);
		},
		url: async (key, options) =>
			`https://files.example/${key}?expiresIn=${options?.expiresIn}`,
	};
	return { files, storage };
}

const Storage = serviceOf<TransferStorage>("storage");
const Deliveries = deliveriesOf();

class Note extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		title: ctx.string,
		rank: ctx.integer,
		token: ctx.optional.string,
		extra: ctx.optional.string,
	})),
	{
		name: "Note",
		unique: ["title"],
		sensitive: ["token"],
		plugins: (ctx) => [ctx.ownable],
	},
) {}

const OWNER = "0198a000-0000-7000-8000-000000000001";
const OTHER = "0198a000-0000-7000-8000-000000000002";
const caller = { userId: OWNER, tenantId: "t1" };

// The command and the application of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

function setUp(
	extra: {
		inlineRows?: number;
		provider?: unknown;
		mode?: "all" | "valid";
	} = {},
) {
	const provider = (extra.provider ?? inMemoryProvider()) as never;
	const Notes = repositoryOf({
		entity: Note,
		provider,
		scope: { key: "tenantId", context: "tenantId" },
		actions: ["create", "findById", "findByTitle", "findPage", "findCursor"],
	});
	const owner = { context: "userId" };
	const columns = ["title", "rank"] as const;
	const inlineRows = extra.inlineRows ?? 3;
	const importing = {
		owner,
		columns: [...columns, "extra"],
		mode: extra.mode ?? "all",
		job: "importNotes",
		storage: Storage,
		inlineRows,
	} as const;
	const Notebook = commandOf({
		name: "Notebook",
		transaction: true,
		useCases: (ctx: typeof StdUseCases.context) => ({
			create: ctx.create(Notes, { owner }),
			export: ctx.export(Notes, {
				owner,
				filter: ["rank"],
				columns: [...columns, "extra"],
				orderBy: [{ key: "rank" }],
				inlineRows,
				job: "exportNotes",
				storage: Storage,
			}),
			exportRun: ctx.exportRun(Notes, {
				storage: Storage,
				orderBy: [{ key: "rank" }],
			}),
			import: ctx.import(Notes, importing),
			importRun: ctx.importRun(Notes, importing),
			status: ctx.transferStatus(Notes, { owner, storage: Storage }),
		}),
		useCasePlugins: StdUseCases,
	} as never) as never as Loose;
	const { files, storage } = memoryFiles();
	const app = applicationOf({
		name: "notes",
		provider,
		entities: { Note, Delivery },
		repositories: { Notes, Deliveries },
		commands: { Notebook },
		services: { storage: () => storage },
		delivery: { repository: Deliveries },
		jobs: {
			exportNotes: {
				run: "Notebook.exportRun",
				context: { tenantId: "$input.tenantId" },
			},
			importNotes: {
				run: "Notebook.importRun",
				context: {
					tenantId: "$input.tenantId",
					userId: "$input.userId",
				},
			},
		},
	} as never) as never as Loose;
	const run = (name: string, input: object, context = caller) =>
		app.commands.Notebook.run(name, input, { context });
	const all = async (context = caller) =>
		(await run("export", {}, context)) as {
			status: string;
			content: string;
			rows: number;
			id?: string;
		};
	return { app, run, all, files, Notes };
}

const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;

describe("export (#665)", () => {
	test("no sensitive value is in the file, and it cannot be a column (#665)", async () => {
		const { run, all } = setUp();
		await run("create", { title: "a", rank: 1, token: "SECRET-VALUE" });
		const { content } = await all();
		expect(content).toBe(`﻿${csv("title,rank,extra", "a,1,")}`);
		expect(content).not.toContain("SECRET-VALUE");
		const Notes = repositoryOf({ entity: Note, actions: ["findCursor"] });
		expect(() =>
			StdUseCases.context.export(Notes, { columns: ["token"] }),
		).toThrow("sensitive");
		class Deep extends entityOf(
			blueprintOf((ctx) => ({
				inside: blueprintOf((inner) => ({
					key: inner.password,
				})),
				name: ctx.string,
			})),
			{ name: "Deep" },
		) {}
		const Deeps = repositoryOf({ entity: Deep, actions: ["findCursor"] });
		expect(() =>
			StdUseCases.context.export(Deeps, { columns: ["inside"] }),
		).toThrow("sensitive");
	});

	test("a cell that starts with = opens as text, and comes back as it was (#665)", async () => {
		const { run, all } = setUp();
		await run("create", { title: "=1+1", rank: -5 });
		const { content } = await all();
		expect(content).toContain("\r\n'=1+1,-5,\r\n");
		const other = setUp();
		await other.run("import", { content });
		expect((await other.all()).content).toBe(content);
	});

	test("never a row of another tenant nor owner, with the filters of the listing (#665)", async () => {
		const { run, all } = setUp();
		await run("create", { title: "mine", rank: 1 });
		await run("create", { title: "second", rank: 2 });
		await run(
			"create",
			{ title: "theirs", rank: 1 },
			{
				userId: OTHER,
				tenantId: "t1",
			},
		);
		await run(
			"create",
			{ title: "abroad", rank: 1 },
			{
				userId: OWNER,
				tenantId: "t2",
			},
		);
		const { content } = await all();
		expect(content).toContain("mine");
		expect(content).not.toContain("theirs");
		expect(content).not.toContain("abroad");
		const filtered = (await run("export", { rank: 2 })) as { content: string };
		expect(filtered.content).toBe(`﻿${csv("title,rank,extra", "second,2,")}`);
	});

	test("past inlineRows a job stores the file, and only who asked reads its link (#665)", async () => {
		const { app, run, all, files } = setUp({ inlineRows: 2 });
		for (const [at, title] of ["a", "b", "c"].entries()) {
			await run("create", { title, rank: at });
		}
		const asked = await all();
		expect(asked.status).toBe("queued");
		const id = asked.id as string;
		expect(await run("status", { id })).toMatchObject({ status: "queued" });
		// A row of another tenant made before the job runs stays out.
		await run(
			"create",
			{ title: "abroad", rank: 0 },
			{
				userId: OWNER,
				tenantId: "t2",
			},
		);
		await app.deliveries.drain();
		const done = await run("status", { id });
		expect(done).toMatchObject({ status: "done", rows: 3, kind: "export" });
		expect(done.url).toContain(`transfers/${id}/file?expiresIn=`);
		const file = await (files.get(`transfers/${id}/file`) as Blob).text();
		expect(file).toContain("a,0,");
		expect(file).not.toContain("abroad");
		for (const context of [
			{ userId: OTHER, tenantId: "t1" },
			{ userId: OWNER, tenantId: "t2" },
		]) {
			await expect(run("status", { id }, context)).rejects.toMatchObject({
				name: "UseCaseEntityNotFound",
			});
		}
		await expect(run("status", { id: "../../x" })).rejects.toMatchObject({
			name: "UseCaseEntityNotFound",
		});
	});

	test("the run of the job is refused when no job calls it (#665)", async () => {
		const { run } = setUp();
		await expect(
			run("exportRun", { transfer: crypto.randomUUID(), tenantId: "t1" }, {
				tenantId: "t1",
			} as never),
		).rejects.toMatchObject({ name: "UseCaseEntityNotFound" });
	});
});

describe("import (#665)", () => {
	test("in all, one invalid row stores nothing, and the issue names row and column (#665)", async () => {
		const { run, all } = setUp();
		const report = await run("import", {
			content: csv("title,rank", "a,1", "b,nope", "c,3"),
		});
		expect(report).toMatchObject({
			status: "done",
			rows: 3,
			stored: 0,
			failed: 1,
			issues: [{ row: 3, column: "rank" }],
		});
		expect((await all()).rows).toBe(0);
	});

	test("in valid, the good rows are stored and the others told (#665)", async () => {
		const { run, all } = setUp({ mode: "valid" });
		await run("create", { title: "taken", rank: 0 });
		const report = await run("import", {
			content: csv("title,rank", "a,1", "taken,2", "a,3"),
		});
		expect(report).toMatchObject({ stored: 1, failed: 2 });
		expect(report.issues.map((issue: { row: number }) => issue.row)).toEqual([
			3, 4,
		]);
		expect((await all()).rows).toBe(2);
	});

	test("a text with half a surrogate pair is an issue of its row, in all and in valid (#893)", async () => {
		for (const [mode, stored] of [
			["all", 0],
			["valid", 2],
		] as const) {
			const { run } = setUp({ mode });
			const report = await run("import", {
				content: csv("title,rank", "a,1", "b\ud800,2", "c,3"),
			});
			expect(report).toMatchObject({
				status: "done",
				stored,
				failed: 1,
				issues: [{ row: 3, column: "title", code: "invalid_value" }],
			});
		}
	});

	test("every row passes the rules of create: owner and tenant come from the call (#665)", async () => {
		const { run, all } = setUp();
		await run("import", { content: csv("title,rank", "a,1") });
		expect((await all()).rows).toBe(1);
		expect((await all({ userId: OTHER, tenantId: "t1" })).rows).toBe(0);
		await expect(
			run("import", { content: csv("title,rank,ownerId", "b,1,x") }),
		).rejects.toMatchObject({ name: "InvalidUseCaseInput" });
	});

	test("an undeclared column, a repeated header and a header that reaches a prototype are refused (#665)", async () => {
		const { run } = setUp();
		for (const content of [
			"title,rank,token\n",
			"title,title\n",
			"__proto__\n1",
			"constructor\n1",
			"title,\n",
		]) {
			await expect(run("import", { content })).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
		}
	});

	test("a row with more or fewer cells than the header is an issue of that row (#665)", async () => {
		const { run } = setUp({ mode: "valid" });
		const report = await run("import", {
			content: "title,rank\r\na\r\nb,1,2\r\nc,3\r\n\r\n",
		});
		expect(report).toMatchObject({ stored: 1, failed: 2 });
	});

	test("rows, cell length and size are refused while reading (#665)", async () => {
		const { run, all } = setUp();
		for (const content of [
			`title,rank\n${"x".repeat(10_001)},1`,
			"x".repeat(1_000_001),
			`title,rank\n${"a,1\n".repeat(10_001)}`,
		]) {
			await expect(run("import", { content })).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
		}
		expect((await all()).rows).toBe(0);
	});

	test("past inlineRows a job stores the rows, and a retry stores none twice (#665)", async () => {
		const { app, run, all, files } = setUp({ inlineRows: 2 });
		const content = csv("title,rank", "a,1", "b,2", "c,3");
		const asked = await run("import", { content });
		expect(asked).toMatchObject({ status: "queued", rows: 3 });
		const id = asked.id as string;
		const key = `transfers/${id}/state.json`;
		const before = await (files.get(key) as Blob).text();
		const input = files.get(`transfers/${id}/input`) as Blob;
		await app.deliveries.drain();
		expect(await run("status", { id })).toMatchObject({
			status: "done",
			stored: 3,
			total: 3,
		});
		expect((await all()).status).toBe("queued");
		// The state as a process that stopped after its commit left it.
		files.set(
			key,
			new Blob([
				JSON.stringify({
					...JSON.parse(before),
					status: "running",
					attempts: 1,
				}),
			]),
		);
		files.set(`transfers/${id}/input`, input);
		await app.jobs.importNotes.enqueue({
			transfer: id,
			tenantId: "t1",
			userId: OWNER,
		});
		await app.deliveries.drain();
		expect(await run("status", { id })).toMatchObject({
			status: "done",
			stored: 3,
			failed: 0,
		});
	});

	test("JSON Lines is read by line, and __proto__ is no column (#665)", async () => {
		const Notes = repositoryOf({ entity: Note, actions: ["create"] });
		const Imports = StdUseCases.context.import(Notes, {
			columns: ["title", "rank", "tenantId", "ownerId"],
			format: "jsonl",
			mode: "valid",
		});
		const report = await Imports.run({
			content: `{"title":"a","rank":1,"tenantId":"t","ownerId":"${OWNER}"}\n\n{"__proto__":{"a":1}}\nnot json\n`,
		} as never);
		expect(report).toMatchObject({ stored: 1, failed: 2 });
		expect(
			(report as unknown as { issues: { row: number }[] }).issues,
		).toMatchObject([{ row: 3 }, { row: 4 }]);
	});

	test("an issue never repeats a sensitive value, and no job keeps it (#665)", async () => {
		const Notes = repositoryOf({
			entity: Note,
			actions: ["create", "findById"],
		});
		const Imports = StdUseCases.context.import(Notes, {
			columns: ["title", "rank", "token", "tenantId", "ownerId"],
		});
		const report = await Imports.run({
			content: `title,rank,token,tenantId,ownerId\na,x,SECRET-VALUE,t,${OWNER}\n`,
		} as never);
		expect(report).toMatchObject({ failed: 1 });
		expect(JSON.stringify(report)).not.toContain("SECRET-VALUE");
		expect(() =>
			StdUseCases.context.import(Notes, {
				columns: ["token"],
				job: "x",
				storage: Storage,
				requester: { context: "userId" },
			}),
		).toThrow("sensitive");
	});

	test("without a transaction, all checks every row before it stores any (#665)", async () => {
		const memory = inMemoryProvider();
		const provider = new Proxy(memory, {
			get: (target, key, receiver) =>
				key === "transaction" ? undefined : Reflect.get(target, key, receiver),
		});
		const Notes = repositoryOf({
			entity: Note,
			provider,
			actions: ["create", "findByTitle", "findPage"],
		});
		const Imports = StdUseCases.context.import(Notes, {
			columns: ["title", "rank", "tenantId", "ownerId"],
		});
		const row = `1,t,${OWNER}`;
		const report = await Imports.run({
			content: csv("title,rank,tenantId,ownerId", `a,${row}`, `a,${row}`),
		} as never);
		expect(report).toMatchObject({
			stored: 0,
			failed: 1,
			issues: [{ row: 3, column: "title" }],
		});
		expect((await Notes.findPage()).total).toBe(0);
	});
});
