import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
	Serial,
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import {
	Delivery,
	DeliveryIndexes,
	IdempotencyKey,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

class User extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email, name: ctx.string })),
	{ name: "User", unique: ["email"] },
) {}
class Note extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		slug: ctx.string,
		rank: ctx.optionalOf(ctx.integer),
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
	})),
	{ name: "Note", unique: ["slug"], schemaVersion: 2 },
) {}
class NoteV1 extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.string, rank: ctx.string })),
	{ name: "Note" },
) {}
class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Ticket", id: Serial },
) {}

/** The lock of a version of the application whose Note had another shape. */
const lock = schemaLockOf(
	applicationOf({ name: "old", entities: { Note: NoteV1 } }).describe(),
);

const indexes = { byTenant: { where: ["tenantId"], orderBy: "slug" } } as const;
const tablesOf = (dialect: "sqlite" | "postgres") => ({
	User: drizzleTableOf(User, { dialect }),
	Note: drizzleTableOf(Note, { dialect, scope: "tenantId", indexes }),
	Ticket: drizzleTableOf(Ticket, { dialect }),
	Delivery: drizzleTableOf(Delivery, { dialect, indexes: DeliveryIndexes }),
	IdempotencyKey: drizzleTableOf(IdempotencyKey, { dialect }),
});

// biome-ignore lint/suspicious/noExplicitAny: a database of either dialect
type Any = any;

type Options = Omit<DrizzleProviderOptions, "db" | "tables">;

const appOf = (provider: ReturnType<typeof drizzleProvider>) =>
	applicationOf({
		name: "first-run",
		entities: { User, Note, Ticket, Delivery, IdempotencyKey },
		repositories: {
			Users: repositoryOf({
				entity: User,
				provider,
				actions: ["create", "findMany"],
			}),
			Notes: repositoryOf({
				entity: Note,
				provider,
				scope: { key: "tenantId", context: "tenantId" },
				indexes,
				actions: ["create", "findMany"],
			}),
			Tickets: repositoryOf({
				entity: Ticket,
				provider,
				actions: ["create", "findMany"],
			}),
			Deliveries: repositoryOf({
				entity: Delivery,
				provider,
				actions: ["findMany"],
			}),
			Keys: repositoryOf({
				entity: IdempotencyKey,
				provider,
				actions: ["findMany"],
			}),
		},
	});

/** One database of a dialect: how to run SQL on it, and what its catalog says. */
interface Store {
	readonly db: DrizzleProviderOptions["db"];
	run(statement: string): Promise<void>;
	/** The names of its tables, but the journal. */
	tables(): Promise<string[]>;
	/** The columns, constraints and indexes of its tables, but the journal. */
	catalog(): Promise<unknown>;
}

/** One instance serves every case; opening a store empties it. */
const client = new PGlite();
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());
setDefaultTimeout(30_000);

const stores = {
	sqlite: async (): Promise<Store> => {
		const sqlite = new Database(":memory:");
		const all = (query: string) => sqlite.query(query).all();
		return {
			db: drizzleSqlite(sqlite),
			run: async (statement) => void sqlite.run(statement),
			tables: async () =>
				(
					all(
						"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'afora_migrations' ORDER BY name",
					) as { name: string }[]
				).map((row) => row.name),
			catalog: async () =>
				all(
					"SELECT name, sql FROM sqlite_master WHERE tbl_name <> 'afora_migrations' ORDER BY name",
				),
		};
	},
	postgres: async (): Promise<Store> => {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		const all = async (query: string) =>
			(await client.query<Record<string, string>>(query)).rows;
		return {
			db: drizzlePglite(client),
			run: async (statement) => void (await client.exec(statement)),
			tables: async () =>
				(
					await all(
						"SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'afora_migrations' ORDER BY 1",
					)
				).map((row) => row.name as string),
			catalog: async () => ({
				columns: await all(
					"SELECT table_name, column_name, data_type, is_nullable, column_default, identity_generation FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'afora_migrations' ORDER BY 1, ordinal_position",
				),
				constraints: await all(
					"SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid::regclass::text <> 'afora_migrations' ORDER BY 1",
				),
				indexes: await all(
					"SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename <> 'afora_migrations' ORDER BY 1",
				),
			}),
		};
	},
};

const NAMES = ["delivery", "idempotency_key", "note", "ticket", "user"];

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`createTables on ${dialect}`, () => {
		const open = stores[dialect];
		const tables = tablesOf(dialect);
		const providerOn = (store: Store, options: Options) =>
			drizzleProvider({ db: store.db, tables, ...options });
		const APPLY = { migrations: "apply", createTables: true } as const;

		it("gives an empty database its tables on the first run, with no lock (#555)", async () => {
			const store = await open();
			const app = appOf(providerOn(store, APPLY));
			const report = await app.migrate({ mode: "apply" });
			expect(report.entities.User).toMatchObject({
				scanned: 0,
				deferred: false,
			});
			expect(await store.tables()).toEqual(NAMES);

			const { Users, Tickets } = app.repositories;
			await Users.create(new User({ email: "ana@example.com", name: "Ana" }));
			expect(await Users.findMany({})).toHaveLength(1);
			const first = await Tickets.create(new Ticket({ title: "One" }));
			const second = await Tickets.create(new Ticket({ title: "Two" }));
			expect([Number(first.id), Number(second.id)]).toEqual([1, 2]);
		});

		it("creates unique keys, composite within a scope, and indexes (#555)", async () => {
			const store = await open();
			await appOf(providerOn(store, APPLY)).migrate({ mode: "apply" });
			const row = (table: string, columns: string, values: string) =>
				store.run(
					`INSERT INTO "${table}" ("id", "createdAt", ${columns}) VALUES (${values})`,
				);
			await row("user", '"email", "name"', "'1', 'now', 'a@b.co', 'A'");
			await expect(
				row("user", '"email", "name"', "'2', 'now', 'a@b.co', 'B'"),
			).rejects.toThrow();
			await row("note", '"tenantId", "slug"', "'1', 'now', 't1', 's'");
			await row("note", '"tenantId", "slug"', "'2', 'now', 't2', 's'");
			await expect(
				row("note", '"tenantId", "slug"', "'3', 'now', 't1', 's'"),
			).rejects.toThrow();
			await expect(
				row("note", '"tenantId", "slug"', "'1', 'now', 't3', 's'"),
			).rejects.toThrow();
			const catalog = JSON.stringify(await store.catalog()).replaceAll(
				'\\"',
				'"',
			);
			for (const name of [
				"user_email_unique",
				"note_tenantId_slug_unique",
				"note_by_tenant",
				"delivery_by_due",
				"delivery_key_unique",
			])
				expect(catalog).toContain(name);
			if (dialect === "postgres")
				expect(catalog).toContain(
					'("tenantId", slug COLLATE "C" NULLS FIRST, id COLLATE "C")',
				);
		});

		it("changes nothing when it runs again, and keeps the rows (#555)", async () => {
			const store = await open();
			const app = appOf(providerOn(store, APPLY));
			await app.migrate({ mode: "apply" });
			await app.repositories.Users.create(
				new User({ email: "ana@example.com", name: "Ana" }),
			);
			const before = await store.catalog();
			await app.migrate({ mode: "apply" });
			await appOf(providerOn(store, APPLY)).migrate({ mode: "apply" });
			expect(await store.catalog()).toEqual(before);
			expect(await app.repositories.Users.findMany({})).toHaveLength(1);
		});

		it("leaves an existing table as it is, whatever it lacks (#555)", async () => {
			const store = await open();
			await store.run(
				`CREATE TABLE "user" ("id" text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "email" text, "name" text, "own" text)`,
			);
			await store.run(
				`INSERT INTO "user" ("id", "createdAt", "own") VALUES ('u1', 'then', 'kept')`,
			);
			const app = appOf(providerOn(store, APPLY));
			await app.migrate({ mode: "apply", destructive: true });
			expect(await store.tables()).toEqual(NAMES);
			// Still there, its own column too.
			await store.run(`UPDATE "user" SET "own" = 'kept' WHERE "id" = 'u1'`);
			expect(JSON.stringify(await store.catalog())).not.toContain(
				"user_email_unique",
			);
		});

		it("creates the current shape on a new database from an old lock (#555)", async () => {
			const reference = await open();
			await appOf(providerOn(reference, APPLY)).migrate({ mode: "apply" });
			const expected = await reference.catalog();
			const store = await open();
			await appOf(providerOn(store, APPLY)).migrate({ mode: "apply", lock });
			expect(await store.catalog()).toEqual(expected);
			const again = await appOf(providerOn(store, APPLY)).migrate({
				mode: "apply",
				lock,
			});
			expect(again.entities.Note?.alreadyApplied).toBe(true);
			expect(await store.catalog()).toEqual(expected);
		});

		it("creates a table that is missing although its plan is recorded (#555)", async () => {
			const store = await open();
			await appOf(providerOn(store, APPLY)).migrate({ mode: "apply", lock });
			const before = await store.catalog();
			await store.run(`DROP TABLE "note"`);
			await appOf(providerOn(store, APPLY)).migrate({ mode: "apply", lock });
			expect(await store.catalog()).toEqual(before);
		});

		it("keeps the journal with a table no entity uses, and runs no recorded plan again (#555)", async () => {
			const store = await open();
			const provider = () =>
				drizzleProvider({
					db: store.db,
					tables: {
						...tables,
						Unused: drizzleTableOf(User, { dialect, name: "unused" }),
					},
					...APPLY,
				});
			class Wider extends entityOf(
				blueprintOf((ctx) => ({
					tenantId: ctx.string,
					slug: ctx.string,
					rank: ctx.optionalOf(ctx.integer),
					tags: ctx.optionalOf(ctx.listOf(ctx.string)),
					legacy: ctx.string,
				})),
				{ name: "Note", unique: ["slug"], schemaVersion: 2 },
			) {}
			const wider = schemaLockOf(
				applicationOf({ name: "old", entities: { Note: Wider } }).describe(),
			);
			const run = () =>
				appOf(provider()).migrate({
					mode: "apply",
					destructive: true,
					lock: wider,
				});
			expect((await run()).entities.Note?.alreadyApplied).toBe(false);
			await store.run(`ALTER TABLE "note" ADD COLUMN "legacy" text`);
			expect((await run()).entities.Note?.alreadyApplied).toBe(true);
			expect(JSON.stringify(await store.catalog())).toContain("legacy");
			expect(await store.tables()).toEqual(NAMES);
		});

		it("creates a missing previous table without running a recorded plan again (#555)", async () => {
			class Old extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string, legacy: ctx.string })),
				{ name: "Entry" },
			) {}
			class Entry extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Entry", previousNames: ["Post"] },
			) {}
			const store = await open();
			const run = () => {
				const provider = drizzleProvider({
					db: store.db,
					tables: {
						Entry: drizzleTableOf(Entry, { dialect }),
						Post: drizzleTableOf(Entry, { dialect, name: "post" }),
					},
					...APPLY,
				});
				return applicationOf({
					name: "renamed",
					entities: { Entry },
					repositories: {
						Entries: repositoryOf({
							entity: Entry,
							provider,
							actions: ["findMany"],
						}),
					},
				}).migrate({
					mode: "apply",
					destructive: true,
					lock: schemaLockOf(
						applicationOf({ name: "old", entities: { Entry: Old } }).describe(),
					),
				});
			};
			await run();
			await store.run(`ALTER TABLE "entry" ADD COLUMN "legacy" text`);
			await store.run(`DROP TABLE "post"`);
			await run();
			expect(await store.tables()).toEqual(["entry", "post"]);
			expect(JSON.stringify(await store.catalog())).toContain("legacy");
		});

		it("writes the same DDL to a file, which gives the same database (#555)", async () => {
			const applied = await open();
			await appOf(providerOn(applied, APPLY)).migrate({ mode: "apply" });
			const expected = await applied.catalog();
			const store = await open();
			const dir = await mkdtemp(join(tmpdir(), "afora-create-"));
			try {
				const file = join(dir, "0000_first.sql");
				const app = appOf(
					providerOn(store, { migrations: { file }, createTables: true }),
				);
				const report = await app.migrate({ mode: "apply" });
				expect(report.entities.Note?.deferred).toBe(true);
				expect(await store.tables()).toEqual([]);
				const text = await readFile(file, "utf8");
				// A run before the file is applied writes it over, the same.
				await app.migrate({ mode: "apply" });
				expect(await readFile(file, "utf8")).toBe(text);
				for (const statement of text.split("--> statement-breakpoint"))
					await store.run(statement);
				expect(await store.catalog()).toEqual(expected);
				await rm(file);
				const after = await app.migrate({ mode: "apply" });
				expect(after.entities.Note?.deferred).toBe(false);
				await expect(readFile(file, "utf8")).rejects.toThrow();
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});

		it("never changes the schema without the option (#555)", async () => {
			const store = await open();
			expect(providerOn(store, {}).migrate).toBeUndefined();
			for (const options of [{}, { createTables: false }])
				await expect(
					appOf(providerOn(store, { migrations: "apply", ...options })).migrate(
						{ mode: "apply" },
					),
				).rejects.toMatchObject({
					details: {
						reason: expect.stringContaining(
							'The table "user" of User does not exist: create it first',
						),
					},
				});
			expect(await store.tables()).toEqual([]);
		});

		it("needs migrations, and a boolean (#555)", async () => {
			const store = await open();
			expect(() => providerOn(store, { createTables: true })).toThrow();
			expect(() =>
				providerOn(store, {
					migrations: "apply",
					createTables: "yes" as never,
				}),
			).toThrow();
		});

		it("creates the table of a previous name the provider has (#555)", async () => {
			class Entry extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Entry", previousNames: ["Post"] },
			) {}
			const store = await open();
			const provider = drizzleProvider({
				db: store.db,
				tables: {
					Entry: drizzleTableOf(Entry, { dialect }),
					Post: drizzleTableOf(Entry, { dialect, name: "post" }),
				},
				...APPLY,
			});
			const app = applicationOf({
				name: "renamed",
				entities: { Entry },
				repositories: {
					Entries: repositoryOf({
						entity: Entry,
						provider,
						actions: ["findMany"],
					}),
				},
			});
			await app.migrate({ mode: "apply" });
			expect(await store.tables()).toEqual(["entry", "post"]);
		});

		it("refuses a table its repository cannot use before creating it (#555)", async () => {
			const store = await open();
			const provider = drizzleProvider({
				db: store.db,
				// Unique in the whole table, where the repository has a scope.
				tables: { ...tables, Note: drizzleTableOf(Note, { dialect }) },
				...APPLY,
			});
			await expect(
				appOf(provider).migrate({ mode: "apply", entities: ["Note"] }),
			).rejects.toMatchObject({
				details: { reason: expect.stringContaining("not within a tenant") },
			});
			expect(await store.tables()).toEqual([]);
		});
	});
}

describe("createTables with tables written by hand", () => {
	class Author extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{ name: "Author" },
	) {}
	class Book extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ name: "Book" },
	) {}
	const library = (
		store: Store,
		// biome-ignore lint/suspicious/noExplicitAny: tables of either dialect
		tables: Record<string, any>,
		options: Options = { migrations: "apply", createTables: true },
	) => {
		const provider = drizzleProvider({ db: store.db, tables, ...options });
		return applicationOf({
			name: "library",
			entities: { Author, Book },
			repositories: {
				Authors: repositoryOf({
					entity: Author,
					provider,
					actions: ["findMany"],
				}),
				Books: repositoryOf({ entity: Book, provider, actions: ["findMany"] }),
			},
		});
	};
	const liteIdentity = {
		createdAt: lite.text("created at"),
		updatedAt: lite.text("updated"),
		deletedAt: lite.text("deleted"),
	};
	const pgIdentity = {
		createdAt: pg.text("created at"),
		updatedAt: pg.text("updated"),
		deletedAt: pg.text("deleted"),
	};

	/** Two tables that point to each other, with names that need quoting. */
	const liteTables = () => {
		const authors = lite.sqliteTable('au"thors', {
			id: lite.text("id").primaryKey(),
			name: lite.text("name").notNull().default("it's"),
			best: lite
				.text("best book")
				.references((): lite.AnySQLiteColumn => books.id, {
					onDelete: "set null",
				}),
			active: lite.integer("active", { mode: "boolean" }).default(true),
			joined: lite
				.integer("joined", { mode: "timestamp" })
				.default(new Date(1_000_000_000_000)),
			since: lite.text("since").default(sql`CURRENT_TIMESTAMP`),
			...liteIdentity,
		});
		const books = lite.sqliteTable(
			"select",
			{
				id: lite.text("id").primaryKey(),
				title: lite.text("title"),
				author: lite
					.text("author")
					.references(() => authors.id, { onDelete: "cascade" }),
				...liteIdentity,
			},
			(table) => [
				lite.index('by "title"').on(sql`${table.title} DESC`),
				lite
					.uniqueIndex("one_title")
					.on(table.author, table.title)
					.where(sql`${table.title} <> ${"it's"}`),
			],
		);
		return { Author: authors, Book: books };
	};
	const pgTables = () => {
		const authors = pg.pgTable('au"thors', {
			id: pg.text("id").primaryKey(),
			name: pg.text("name").notNull().default("it's"),
			best: pg
				.text("best book")
				.references((): pg.AnyPgColumn => books.id, { onDelete: "set null" }),
			active: pg.boolean("active").default(true),
			joined: pg
				.timestamp("joined", { withTimezone: true })
				.default(new Date(1_000_000_000_000)),
			meta: pg.jsonb("meta").default({ note: "it's" }),
			...pgIdentity,
		});
		const books = pg.pgTable(
			"select",
			{
				id: pg.text("id").primaryKey(),
				title: pg.text("title"),
				author: pg
					.text("author")
					.references(() => authors.id, { onDelete: "cascade" }),
				...pgIdentity,
			},
			(table) => [
				pg.index('by "title"').on(table.title.desc().nullsLast()),
				pg
					.uniqueIndex("one_title")
					.on(table.author, table.title)
					.where(sql`${table.title} <> ${"it's"}`),
			],
		);
		return { Author: authors, Book: books };
	};

	it("creates foreign keys in a cycle, defaults, orders and quoted names on SQLite (#555)", async () => {
		const store = await stores.sqlite();
		await library(store, liteTables()).migrate({ mode: "apply" });
		expect(await store.catalog()).toMatchSnapshot();
		await store.run(`INSERT INTO "au""thors" ("id") VALUES ('a')`);
		await store.run(`INSERT INTO "select" ("id", "author") VALUES ('b', 'a')`);
	});

	it("creates foreign keys in a cycle, defaults, orders and quoted names on Postgres (#555)", async () => {
		const store = await stores.postgres();
		await library(store, pgTables()).migrate({ mode: "apply" });
		expect(await store.catalog()).toMatchSnapshot();
		await store.run(`INSERT INTO "au""thors" ("id") VALUES ('a')`);
		await store.run(`INSERT INTO "select" ("id", "author") VALUES ('b', 'a')`);
		await expect(
			store.run(`INSERT INTO "select" ("id", "author") VALUES ('c', 'none')`),
		).rejects.toThrow();
	});

	it("creates what one entity needs, and names a table nobody creates (#555)", async () => {
		const store = await stores.postgres();
		const { Author: author, Book: book } = pgTables();
		await expect(
			library(store, { Book: book }).migrate({
				mode: "apply",
				entities: ["Book"],
			}),
		).rejects.toMatchObject({
			details: {
				reason: expect.stringContaining(
					'has a foreign key to "au"thors", which does not exist',
				),
			},
		});
		expect(await store.tables()).toEqual([]);
		await library(store, { Author: author, Book: book }).migrate({
			mode: "apply",
			entities: ["Book"],
		});
		expect(await store.tables()).toEqual(['au"thors', "select"]);
	});

	it("names columns by the casing of the database (#555)", async () => {
		const sqlite = new Database(":memory:");
		const store = {
			...(await stores.sqlite()),
			db: drizzleSqlite(sqlite, { casing: "snake_case" }),
		};
		const Book = lite.sqliteTable(
			"book",
			{
				id: lite.text().primaryKey(),
				title: lite.text(),
				createdAt: lite.text(),
				updatedAt: lite.text(),
			},
			(table) => [lite.index("by_created").on(table.createdAt)],
		);
		const app = library(store, { Book });
		await app.migrate({ mode: "apply", entities: ["Book"] });
		await app.migrate({ mode: "apply", entities: ["Book"] });
		expect(
			sqlite
				.query("PRAGMA table_info(book)")
				.all()
				.map((column) => (column as { name: string }).name),
		).toEqual(["id", "title", "created_at", "updated_at"]);
		expect(await app.repositories.Books.findMany({})).toEqual([]);
	});

	it("refuses what it does not create, and leaves nothing behind (#555)", async () => {
		const store = await stores.postgres();
		const base = { id: pg.text("id").primaryKey(), ...pgIdentity };
		const state = pg.pgEnum("state", ["open", "closed"]);
		const refused = [
			pg.pgSchema("other").table("book", base),
			pg.pgTable("book", { ...base, state: state("state").array() }),
			pg.pgTable("book", base).enableRLS(),
			// The database refuses the index, after the table.
			pg.pgTable("book", base, (table) => [
				pg.index("bad").on(sql`no_such_function(${table.id})`),
			]),
		];
		for (const Book of refused)
			await expect(
				library(store, { Book }).migrate({ mode: "apply", entities: ["Book"] }),
			).rejects.toThrow();
		expect(await store.tables()).toEqual([]);
	});

	it("refuses a table found through the search_path in another schema (#555)", async () => {
		const store = await stores.postgres();
		const Book = pg.pgTable("book", {
			id: pg.text("id").primaryKey(),
			...pgIdentity,
		});
		await store.run(
			`DROP SCHEMA IF EXISTS app CASCADE; CREATE SCHEMA app; CREATE TABLE public.book (id text PRIMARY KEY, "created at" text, updated text, deleted text); SET search_path TO app, public`,
		);
		try {
			await expect(
				library(store, { Book }).migrate({ mode: "apply", entities: ["Book"] }),
			).rejects.toMatchObject({
				details: {
					reason: expect.stringContaining(
						'The table "book" is in the schema "public"',
					),
				},
			});
			// It is not hidden: the name still finds it.
			await store.run(`DROP TABLE book`);
			await store.run(`SET search_path TO public`);
			expect(await store.tables()).toEqual([]);
		} finally {
			await store.run(`SET search_path TO public; DROP SCHEMA app CASCADE`);
		}
	});

	it("does not advise createTables for a table in a schema of its own (#555)", async () => {
		const store = await stores.postgres();
		await store.run(
			`DROP SCHEMA IF EXISTS other CASCADE; CREATE SCHEMA other; CREATE TABLE other.book (id text)`,
		);
		const Book = pg
			.pgSchema("other")
			.table("book", { id: pg.text("id").primaryKey(), ...pgIdentity });
		await expect(
			library(store, { Book }).migrate({ mode: "apply", entities: ["Book"] }),
		).rejects.toMatchObject({
			details: { reason: expect.not.stringContaining("createTables") },
		});
		await store.run(`DROP SCHEMA other CASCADE`);
	});

	it("creates its journal when another process does at the same time (#555)", async () => {
		const store = await stores.postgres();
		let refused = 0;
		const execute = (store.db as Any).execute.bind(store.db);
		(store.db as Any).execute = async (query: Any) => {
			const text = JSON.stringify(query.queryChunks);
			if (refused === 0 && text.includes("CREATE TABLE IF NOT EXISTS")) {
				refused += 1;
				throw Object.assign(new Error("duplicate key value"), {
					name: "PostgresError",
					code: "23505",
				});
			}
			return execute(query);
		};
		const provider = drizzleProvider({
			db: store.db,
			tables: tablesOf("postgres"),
			migrations: "apply",
			createTables: true,
		});
		const report = await appOf(provider).migrate({ mode: "apply", lock });
		expect(refused).toBe(1);
		expect(report.entities.Note?.alreadyApplied).toBe(false);
	});

	it("goes on when another process creates the tables meanwhile (#555)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-race-"));
		try {
			const file = join(dir, "app.db");
			const other = new Database(file, { create: true });
			const sqlite = new Database(file);
			const { Author: author, Book: book } = liteTables();
			// The other process wins between the look and the creation.
			const run = sqlite.run.bind(sqlite);
			const db = drizzleSqlite(sqlite);
			const ran = db.run.bind(db);
			let raced = false;
			db.run = ((query: Parameters<typeof ran>[0]) => {
				if (!raced) {
					raced = true;
					other.run(
						`CREATE TABLE "select" ("id" text PRIMARY KEY, "title" text, "author" text, "created at" text, "updated" text, "deleted" text)`,
					);
				}
				return ran(query);
			}) as typeof db.run;
			await library(
				{ ...(await stores.sqlite()), db },
				{ Author: author, Book: book },
			).migrate({ mode: "apply" });
			run(`INSERT INTO "au""thors" ("id") VALUES ('a')`);
			sqlite.close();
			other.close();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
