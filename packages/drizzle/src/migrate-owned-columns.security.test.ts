import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as drizzleServer } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite";
import {
	integer as sqliteInteger,
	sqliteTable,
	text as sqliteText,
} from "drizzle-orm/sqlite-core";
import { drizzleProvider, drizzleTableOf } from "./index";

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;
type Row = Record<string, unknown>;
const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});

interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: Any;
	run(statement: string): Promise<unknown>;
	rows(statement: string): Promise<Row[]>;
	/** The names of the indexes, tables and triggers. */
	objects(): Promise<string[]>;
}

const sqlite = async (): Promise<Store> => {
	const client = new Database(":memory:");
	return {
		dialect: "sqlite",
		db: drizzle({ client }),
		run: async (statement) => client.run(statement),
		rows: async (statement) => client.query(statement).all() as Row[],
		objects: async () =>
			(client.query("select name from sqlite_master").all() as Row[]).map(
				({ name }) => String(name),
			),
	};
};
const postgresOver = (
	db: unknown,
	rows: (statement: string) => Promise<Row[]>,
): Store => {
	return {
		dialect: "postgres",
		db,
		run: rows,
		rows,
		objects: async () =>
			(
				await rows(
					"select indexname as name from pg_indexes where schemaname = current_schema()",
				)
			).map(({ name }) => String(name)),
	};
};
const stores: [string, () => Promise<Store>][] = [
	["SQLite", sqlite],
	[
		"PGlite",
		async () => {
			const client = new PGlite();
			return postgresOver(
				drizzlePostgres({ client }),
				async (statement) => (await client.query(statement)).rows as Row[],
			);
		},
	],
];
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	const schema = `afora_owned_test_${process.pid}`;
	const pool = new SQL(url, {
		max: 4,
		connection: { search_path: schema },
	} as never);
	afterAll(async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.close();
	});
	stores.push([
		"a Postgres server",
		async () => {
			await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
			await pool.unsafe(`CREATE SCHEMA ${schema}`);
			return postgresOver(
				drizzleServer({ client: pool }),
				async (statement) => [...(await pool.unsafe(statement))] as Row[],
			);
		},
	]);
}

const OWN = ["id", "createdAt", "updatedAt", "deletedAt", "title", "notes"];

/** The table of the articles, written by hand, declaring the columns of `extra`. */
const tableOf = (
	{ dialect }: Store,
	extra: Readonly<Record<string, "text" | "integer">> = {},
): Any => {
	const [make, words, number] =
		dialect === "postgres"
			? [pgTable, text, integer]
			: [sqliteTable, sqliteText, sqliteInteger];
	return (make as Any)("articles", {
		...Object.fromEntries(
			OWN.map((key) => [
				key,
				key === "id" ? (words as Any)(key).primaryKey() : (words as Any)(key),
			]),
		),
		...Object.fromEntries(
			Object.entries(extra).map(([name, type]) => [
				name,
				((type === "text" ? words : number) as Any)(name),
			]),
		),
	});
};

/** Creates that table with more columns, as the application would. */
const createTable = (store: Store, more: readonly string[]) =>
	store.run(
		`create table articles (${[
			...OWN.map((key) => `"${key}" text${key === "id" ? " primary key" : ""}`),
			...more,
		].join(", ")})`,
	);

const build = (
	{ dialect, db }: Store,
	{
		encrypted = true,
		text = [],
		searched = [],
		table,
		tables = {},
		providerText,
		migrations,
	}: {
		encrypted?: boolean;
		text?: readonly string[];
		searched?: readonly string[];
		table?: unknown;
		tables?: Record<string, unknown>;
		providerText?: Record<string, readonly string[]>;
		migrations?: "apply";
	},
): Any => {
	class Article extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string, notes: ctx.string })),
		{
			name: "Article",
			change: ["notes"],
			...(encrypted ? { encrypted: ["notes"], acceptPlain: ["notes"] } : {}),
		},
	) {}
	const options: Any = {
		...(text.length + searched.length > 0
			? { text: [...new Set([...text, ...searched])] }
			: {}),
		...(searched.length > 0
			? { indexes: { words: { where: [], search: searched } } }
			: {}),
	};
	return applicationOf({
		name: "press",
		runtime: { cipher },
		entities: { Article },
		repositories: {
			Articles: (repositoryOf as Any)({
				entity: Article,
				actions: ["create", "findById", "patch"],
				...options,
			}),
		},
		provider: drizzleProvider({
			db,
			tables: {
				Article:
					table ??
					(drizzleTableOf as Any)(Article, {
						dialect,
						name: "articles",
						...options,
					}),
				...tables,
			},
			...(providerText === undefined ? {} : { text: providerText }),
			...(migrations === undefined ? {} : { createTables: true, migrations }),
		} as Any),
	});
};

const reported = async (app: Any, options: Any) =>
	(await app.migrate(options)).entities.Article;

for (const [name, open] of stores) {
	describe(`SEC-141: app.migrate writes to its own copies alone, on ${name}`, () => {
		const insert = (store: Store, more: Row = {}, notes = "Call back") => {
			const row: Row = {
				id: "01890000-0000-7000-8000-000000000001",
				createdAt: "2026-01-01T00:00:00.000Z",
				title: "One",
				notes,
				...more,
			};
			return store.run(
				`insert into articles (${Object.keys(row)
					.map((key) => `"${key}"`)
					.join(", ")}) values (${Object.values(row)
					.map((value) => (typeof value === "number" ? value : `'${value}'`))
					.join(", ")})`,
			);
		};
		const first = async (store: Store) =>
			(await store.rows("select * from articles"))[0] as Row;

		for (const declared of [false, true]) {
			test(`a column that is no text is left alone, ${declared ? "declared" : "undeclared"} (SEC-141)`, async () => {
				const store = await open();
				await createTable(store, ["notes_words integer"]);
				await insert(store, { notes_words: 2 });
				const app = build(store, {
					table: tableOf(store, declared ? { notes_words: "integer" } : {}),
				});
				// One that the table declares and the entity lacks is a key of the
				// row, which `destructive` removes as any other.
				for (const destructive of declared ? [false] : [false, true]) {
					await app.migrate({ mode: "apply", destructive });
					expect((await first(store)).notes_words).toBe(2);
				}
				expect((await first(store)).notes).toStartWith("afora:enc:");
				const report = await reported(app, { mode: "check" });
				expect(report).toMatchObject(
					declared
						? { removalPending: 1, removedKeys: ["notes_words"] }
						: { upToDate: 1 },
				);
				expect(report.notes).toBeUndefined();
			});
		}

		test("a column that has to have a value does not stop a row half way (SEC-141)", async () => {
			const store = await open();
			await createTable(store, [
				"notes_words integer not null",
				"notes_folded text not null",
			]);
			await insert(store, { notes_words: 2, notes_folded: "mine" });
			const app = build(store, { table: tableOf(store) });
			for (const destructive of [false, true]) {
				expect(
					await reported(app, { mode: "apply", destructive }),
				).toMatchObject({ scanned: 1, invalid: [] });
			}
			expect(await first(store)).toMatchObject({
				notes_words: 2,
				notes_folded: "mine",
			});
		});

		test("what another entity over the table declares is left alone (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["notes_folded text"]);
			await insert(store, { notes_folded: "folded by hand" });
			const app = build(store, {
				table: tableOf(store),
				tables: { Stats: tableOf(store, { notes_folded: "text" }) },
			});
			for (const destructive of [false, true]) {
				await app.migrate({ mode: "apply", destructive });
				expect((await first(store)).notes_folded).toBe("folded by hand");
			}
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upToDate: 1,
			});
		});

		test("a text that cannot be told apart is named, and only destructive empties it (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["notes_folded text"]);
			await insert(store, { notes_folded: "written long ago" });
			const app = build(store, { table: tableOf(store) });
			const applied = await reported(app, { mode: "apply" });
			expect(applied.notes?.join()).toContain('"notes_folded"');
			expect((await first(store)).notes_folded).toBe("written long ago");
			const checked = await reported(app, { mode: "check" });
			expect(checked).toMatchObject({
				upToDate: 0,
				upgraded: 0,
				removalPending: 1,
			});
			expect(checked.notes).toHaveLength(1);
			expect(checked.notes[0]).toContain('"notes_folded"');
			expect(checked.notes[0]).toContain("destructive");
			expect(checked.notes[0]).not.toContain("written long ago");
			await app.migrate({ mode: "apply", destructive: true });
			expect((await first(store)).notes_folded).toBeNull();
			const after = await reported(app, { mode: "check" });
			expect(after).toMatchObject({ upToDate: 1 });
			expect(after.notes).toBeUndefined();
		});

		test("the folded text of the value is a copy, wherever the row is (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["notes_folded text", "notes_words text"]);
			await insert(store, {
				notes_folded: "call back",
				notes_words: "call back",
			});
			const app = build(store, { table: tableOf(store) });
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upgraded: 1,
			});
			await app.migrate({ mode: "apply" });
			const copied = { notes_folded: null, notes_words: null };
			expect(await first(store)).toMatchObject(copied);
			// Encrypted already, as by a write.
			await store.run("update articles set notes_words = 'call back'");
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upgraded: 1,
				upToDate: 0,
			});
			expect((await reported(app, { mode: "apply" })).notes).toBeUndefined();
			expect(await first(store)).toMatchObject(copied);
		});

		test("a copy in a column the table declares is told (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["notes_folded text"]);
			await insert(store, { notes_folded: "call back" });
			const app = build(store, {
				table: tableOf(store, { notes_folded: "text" }),
			});
			const applied = await reported(app, { mode: "apply" });
			expect(applied.notes?.join()).toContain('"notes_folded"');
			expect((await first(store)).notes_folded).toBe("call back");
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upToDate: 0,
				removalPending: 1,
			});
			await app.migrate({ mode: "apply", destructive: true });
			expect((await first(store)).notes_folded).toBeNull();
		});

		for (const where of ["not null", "declared by another"] as const) {
			test(`a copy that must not be written is told: ${where} (SEC-141)`, async () => {
				const store = await open();
				const other = where !== "not null";
				await createTable(store, [
					`notes_folded text${other ? "" : " not null"}`,
				]);
				await insert(store, { notes_folded: "call back" });
				const app = build(store, {
					table: tableOf(store),
					tables: other
						? { Stats: tableOf(store, { notes_folded: "text" }) }
						: {},
				});
				for (const destructive of [false, true]) {
					expect(
						await reported(app, { mode: "apply", destructive }),
					).toMatchObject({ scanned: 1, invalid: [] });
					expect((await first(store)).notes_folded).toBe("call back");
				}
				const report = await reported(app, { mode: "check" });
				expect(report).toMatchObject({ upToDate: 0, removalPending: 1 });
				expect(report.notes?.join()).toContain('"notes_folded"');
				expect(report.notes?.join()).not.toContain("destructive");
			});
		}

		test("a copy made by afora goes though it is not that of the value now (SEC-141)", async () => {
			const store = await open();
			const before = build(store, {
				encrypted: false,
				searched: ["notes"],
				migrations: "apply",
			});
			await before.migrate({ mode: "apply" });
			await before.repositories.Articles.create({
				title: "One",
				notes: "Older words",
			});
			await store.run(
				"update articles set notes_words = 'older still', notes_folded = 'older still'",
			);
			const app = build(store, { migrations: "apply" });
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upgraded: 1,
			});
			const applied = await reported(app, { mode: "apply" });
			expect(applied.notes).toBeUndefined();
			expect(await first(store)).toMatchObject({
				notes_folded: null,
				notes_words: null,
			});
			expect((await store.objects()).join()).not.toContain("articles_search_");
			expect(await reported(app, { mode: "check" })).toMatchObject({
				upToDate: 1,
			});
		});

		test("an index and a table that only have such a name stay (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["notes_words text"]);
			await insert(store);
			await store.run(
				"create index articles_search_0badcafe on articles (title)",
			);
			if (store.dialect === "sqlite") {
				await store.run("create table articles_search_deadbeef (n integer)");
				await store.run(
					"create trigger articles_search_deadbeef_insert after insert on articles begin insert into articles_search_deadbeef values (1); end",
				);
			}
			const mine = (await store.objects()).filter((each) =>
				each.startsWith("articles_search_"),
			);
			await build(store, { migrations: "apply" }).migrate({ mode: "apply" });
			// As a table that keeps the text of another key is brought up too.
			await build(store, { migrations: "apply", text: ["title"] }).migrate({
				mode: "apply",
			});
			expect(await store.objects()).toEqual(expect.arrayContaining(mine));
		});

		test("a column of the application is not taken for the words of a search (SEC-141)", async () => {
			const store = await open();
			await createTable(store, ["title_words integer"]);
			await insert(store, { title_words: 2 });
			const app = build(store, { migrations: "apply", searched: ["title"] });
			const failed = await app
				.migrate({ mode: "apply" })
				.catch((error: unknown) => error);
			expect(String((failed as Any)?.details?.reason)).toContain(
				'"title_words"',
			);
			expect((await first(store)).title_words).toBe(2);
		});
	});
}
