import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "@afora/core";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
} from "@afora/core/experimental";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import type { StorageService } from "../../storage/src/index";
import { localStorage } from "../../storage/src/std/local";
import { createStatementsOf, type DdlDialect } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

// #665: export and import over a database, with files kept on the disk.

/** Postgres runs when `AFORA_POSTGRES_URL` names a server, in a schema of its own. */
const url = process.env.AFORA_POSTGRES_URL;

class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		rank: ctx.integer,
	})),
	{ name: "Note", unique: ["title"], plugins: (ctx) => [ctx.ownable] },
) {}

const context = {
	userId: "0198a000-0000-7000-8000-000000000001",
};

// The command and the application of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

const directories: string[] = [];
afterAll(async () => {
	for (const directory of directories)
		await rm(directory, { recursive: true, force: true });
});

function cases(
	store: string,
	open: () => Promise<ReturnType<typeof drizzleProvider>>,
) {
	async function setUp(transaction: boolean, mode: "all" | "valid" = "all") {
		const opened = await open();
		/** Makes the next commit after a state that says done fail. */
		const fault = { commit: false, done: false };
		const provider = new Proxy(opened, {
			get: (target, key, receiver) => {
				const value = Reflect.get(target, key, receiver);
				if (key !== "transaction") return value;
				return (run: (tx: unknown) => Promise<unknown>) =>
					(value as (run: unknown) => Promise<unknown>).call(
						target,
						async (tx: unknown) => {
							const result = await run(tx);
							if (fault.commit && fault.done) {
								fault.commit = false;
								throw new Error("commit refused");
							}
							return result;
						},
					);
			},
		});
		const directory = await mkdtemp(join(tmpdir(), "afora-transfer-"));
		directories.push(directory);
		const disk = localStorage({ directory });
		const files: StorageService = {
			...disk,
			put: async (name, body, options) => {
				if (name.endsWith("/state.json")) {
					fault.done = (await (body as Blob).text()).includes(
						'"status":"done"',
					);
				}
				return disk.put(name, body, options);
			},
		};
		const Notes = repositoryOf({
			entity: Note,
			provider,
			actions: ["create", "findById", "findByTitle", "findCursor"],
		});
		const Deliveries = deliveriesOf();
		const owner = { context: "userId" } as const;
		const columns = ["title", "rank"] as const;
		const storage = serviceOf<StorageService>("storage");
		const importing = {
			owner,
			columns,
			mode,
			job: "importNotes",
			storage,
			inlineRows: 5,
		};
		const Notebook = commandOf({
			name: "Notebook",
			...(transaction ? { transaction: true } : {}),
			useCases: (ctx: typeof StdUseCases.context) =>
				({
					import: ctx.import(Notes, importing),
					importRun: ctx.importRun(Notes, importing),
					export: ctx.export(Notes, {
						owner,
						columns,
						orderBy: [{ key: "rank" }],
						inlineRows: 5,
						job: "exportNotes",
						storage,
					} as never),
					exportRun: ctx.exportRun(Notes, {
						storage,
						orderBy: [{ key: "rank" }],
					} as never),
					status: ctx.transferStatus(Notes, {
						owner,
						storage,
					} as never),
				}) as never,
			useCasePlugins: StdUseCases,
		} as never) as never as Loose;
		const app = applicationOf({
			name: "notes",
			provider: provider as never,
			entities: { Note, Delivery },
			repositories: { Notes, Deliveries },
			commands: { Notebook },
			services: { storage: () => files },
			delivery: { repository: Deliveries },
			jobs: {
				exportNotes: { run: "Notebook.exportRun" },
				importNotes: {
					run: "Notebook.importRun",
					context: { userId: "$input.userId" },
				},
			},
		} as never) as never as Loose;
		const run = (name: string, input: object) =>
			app.commands.Notebook.run(name, input, { context });
		const rows = async () =>
			(await app.repositories.Notes.findCursor({ limit: 1000 })).items.length;
		return { app, run, rows, fault };
	}

	const csv = (from: number, to: number) =>
		[
			"title,rank",
			...Array.from(
				{ length: to - from },
				(_, i) => `n${from + i},${from + i}`,
			),
		].join("\n");

	describe(`files over ${store} (#665)`, () => {
		test("a commit that fails after done loses no row (#665)", async () => {
			const { app, run, rows, fault } = await setUp(true);
			const stored = await run("import", { content: csv(0, 20) });
			fault.commit = true;
			await app.deliveries.drain();
			expect(await rows()).toBe(0);
			expect(await run("status", { id: stored.id })).toMatchObject({
				status: "running",
			});
			setSystemTime(new Date(Date.now() + 120_000));
			await app.deliveries.drain();
			setSystemTime();
			expect(await rows()).toBe(20);
			expect(await run("status", { id: stored.id })).toMatchObject({
				status: "done",
				stored: 20,
			});
		});

		for (const transaction of [true, false]) {
			test(`in valid, a row with a NUL is an issue or a row, never the end of the import (${transaction}) (#665)`, async () => {
				const { run, rows } = await setUp(transaction, "valid");
				const result = await run("import", {
					content: "title,rank\na,1\nb\u0000,2\nc,3\n",
				});
				// Postgres refuses the character, SQLite keeps it.
				const refused = store === "Postgres" ? 1 : 0;
				expect(result).toMatchObject({
					stored: 3 - refused,
					failed: refused,
				});
				expect(await rows()).toBe(3 - refused);
			});
		}
		for (const transaction of [true, false]) {
			const how = transaction
				? "in the transaction of the command"
				: "with no transaction of the command";

			test(`"all" stores nothing when a row fails, ${how} (#665)`, async () => {
				const { run, rows } = await setUp(transaction);
				const result = await run("import", {
					content: "title,rank\na,1\nb,2\na,3\n",
				});
				expect(result.stored).toBe(0);
				expect(result.issues[0]).toMatchObject({ row: 4 });
				expect(await rows()).toBe(0);
			});

			test(`a large file is imported and exported by jobs, ${how} (#665)`, async () => {
				const { app, run, rows } = await setUp(transaction);
				const stored = await run("import", { content: csv(0, 620) });
				await app.deliveries.drain();
				expect(await run("status", { id: stored.id })).toMatchObject({
					status: "done",
					stored: 620,
				});
				expect(await rows()).toBe(620);
				const asked = await run("export", {});
				await app.deliveries.drain();
				const done = await run("status", { id: asked.id });
				expect(done).toMatchObject({ status: "done", rows: 620 });
				// A disk gives no URL, so the content itself comes back.
				expect(done.content.split("\r\n")).toEqual([
					"﻿title,rank",
					...csv(0, 620).split("\n").slice(1),
					"",
				]);
			});

			test(`a job that fails on a row stores nothing, ${how} (#665)`, async () => {
				const { app, run, rows } = await setUp(transaction);
				const stored = await run("import", {
					content: `${csv(0, 20)}\nn3,99\n`,
				});
				await app.deliveries.drain();
				expect(await run("status", { id: stored.id })).toMatchObject({
					stored: 0,
				});
				expect(await rows()).toBe(0);
			});
		}
	});
}

cases("SQLite", async () => {
	const tables = {
		Note: drizzleTableOf(Note, { dialect: "sqlite" }),
		Delivery: drizzleTableOf(Delivery, {
			dialect: "sqlite",
			indexes: DeliveryIndexes,
		}),
	};
	const client = new Database(":memory:");
	const db = drizzleSqlite({ client });
	for (const statement of createStatementsOf(
		Object.values(tables),
		(db as unknown as { dialect: DdlDialect }).dialect,
		false,
	))
		client.run(statement);
	return drizzleProvider({ db, tables });
});

if (url !== undefined) {
	const client = new SQL(url);
	const schemas: string[] = [];
	const clients: SQL[] = [];
	afterAll(async () => {
		for (const opened of clients) await opened.close();
		for (const schema of schemas)
			await client.unsafe(`drop schema "${schema}" cascade`);
		await client.close();
	});
	cases("Postgres", async () => {
		const schema = `afora_transfer_${process.pid}_${schemas.length}`;
		schemas.push(schema);
		await client.unsafe(`create schema "${schema}"`);
		const own = new SQL(url, { connection: { search_path: schema }, max: 4 });
		clients.push(own);
		const tables = {
			Note: drizzleTableOf(Note, { dialect: "postgres" }),
			Delivery: drizzleTableOf(Delivery, {
				dialect: "postgres",
				indexes: DeliveryIndexes,
			}),
		};
		const db = drizzlePostgres({ client: own });
		for (const statement of createStatementsOf(
			Object.values(tables),
			(db as unknown as { dialect: DdlDialect }).dialect,
			true,
		))
			await own.unsafe(statement);
		return drizzleProvider({ db, tables });
	});
}
