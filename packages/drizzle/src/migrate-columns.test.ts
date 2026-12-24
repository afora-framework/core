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
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";
import { distinctUniqueNameOf } from "./names";

// biome-ignore lint/suspicious/noExplicitAny: entities and tables of either dialect
type Any = any;

const client = new PGlite();
afterAll(() => client.close());
setDefaultTimeout(30_000);

interface Store {
	/** A new one each time, as Drizzle caches the casing of a table by its name. */
	readonly db: DrizzleProviderOptions["db"];
	run(statement: string): Promise<void>;
	rows(query: string): Promise<Record<string, unknown>[]>;
	columns(table: string): Promise<string[]>;
	/** The unique indexes, but those of primary keys, as `table: name (columns)`. */
	uniques(): Promise<string[]>;
}

const open = {
	async sqlite(casing?: "snake_case"): Promise<Store> {
		const sqlite = new Database(":memory:");
		const rows = async (query: string) =>
			sqlite.query(query).all() as Record<string, unknown>[];
		return {
			get db() {
				return drizzleSqlite(sqlite, casing ? { casing } : {});
			},
			run: async (statement) => void sqlite.run(statement),
			rows,
			columns: async (table) =>
				(await rows(`PRAGMA table_info("${table}")`)).map((row) =>
					String(row.name),
				),
			uniques: async () =>
				(
					await rows(
						`SELECT m.tbl_name || ': ' || m.name || ' (' || (SELECT group_concat(COALESCE(i.name, '?'), ', ') FROM pragma_index_info(m.name) i) || ')' AS line FROM sqlite_master m WHERE m.type = 'index' AND m.sql LIKE 'CREATE UNIQUE%' ORDER BY 1`,
					)
				).map((row) => String(row.line)),
		};
	},
	async postgres(casing?: "snake_case"): Promise<Store> {
		await client.exec(
			"SET search_path TO public; DROP SCHEMA IF EXISTS tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public",
		);
		const rows = async (query: string) =>
			(await client.query<Record<string, unknown>>(query)).rows;
		return {
			get db() {
				return drizzlePglite(client, casing ? { casing } : {});
			},
			run: async (statement) => void (await client.exec(statement)),
			rows,
			columns: async (table) =>
				(
					await rows(
						`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`,
					)
				).map((row) => String(row.name)),
			uniques: async () =>
				(
					await rows(
						`SELECT t.relname || ': ' || i.relname || ' (' || (SELECT string_agg(a.attname, ', ' ORDER BY array_position(x.indkey::int2[], a.attnum)) FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = ANY(x.indkey)) || ')' AS line FROM pg_index x JOIN pg_class t ON t.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid WHERE x.indisunique AND NOT x.indisprimary AND t.relnamespace = 'public'::regnamespace AND t.relname <> 'afora_migrations' ORDER BY 1`,
					)
				).map((row) => String(row.line)),
		};
	},
};

/** An entity named `name` with text keys. */
const entity = (
	name: string,
	keys: readonly string[],
	unique: readonly string[] = [],
	optional: readonly string[] = [],
): Any =>
	class extends entityOf(
		blueprintOf((ctx) =>
			Object.fromEntries(
				keys.map((key) => [
					key,
					optional.includes(key) ? ctx.optionalOf(ctx.string) : ctx.string,
				]),
			),
		) as Any,
		{ name, unique: unique as never },
	) {};

interface Run {
	readonly from?: Record<string, Any>;
	readonly tables?: Record<string, Any>;
	readonly scope?: string;
	readonly destructive?: boolean;
	readonly options?: Omit<DrizzleProviderOptions, "db" | "tables">;
}

for (const dialect of ["sqlite", "postgres"] as const) {
	const { text } = dialect === "sqlite" ? lite : pg;
	const { uniqueIndex } = (dialect === "sqlite" ? lite : pg) as typeof pg;
	const make = (dialect === "sqlite" ? lite.sqliteTable : pg.pgTable) as Any;
	const identity = () => ({
		id: (text as Any)("id").primaryKey(),
		createdAt: (text as Any)("createdAt"),
		updatedAt: (text as Any)("updatedAt"),
		deletedAt: (text as Any)("deletedAt"),
	});
	const appOf = (
		store: Store,
		entities: Record<string, Any>,
		{ tables, scope, options }: Run = {},
	): Any => {
		const provider = drizzleProvider({
			db: store.db,
			tables:
				tables ??
				Object.fromEntries(
					Object.entries(entities).map(([name, each]) => [
						name,
						drizzleTableOf(each, { dialect, ...(scope ? { scope } : {}) }),
					]),
				),
			migrations: "apply",
			createTables: true,
			...options,
		} as DrizzleProviderOptions);
		return applicationOf({
			name: "columns",
			entities,
			repositories: Object.fromEntries(
				Object.entries(entities).map(([name, each]) => [
					`${name}s`,
					repositoryOf({
						entity: each,
						provider,
						actions: ["create", "findMany"],
						...(scope ? { scope: { key: scope, context: scope } } : {}),
					} as Any),
				]),
			),
		} as Any);
	};
	const lockOf = (entities: Record<string, Any>) =>
		schemaLockOf(applicationOf({ name: "columns", entities }).describe());
	const migrate = (
		store: Store,
		entities: Record<string, Any>,
		run: Run = {},
	): Promise<Any> =>
		appOf(store, entities, run).migrate({
			mode: "apply",
			...(run.from ? { lock: lockOf(run.from) } : {}),
			...(run.destructive ? { destructive: true } : {}),
		});
	const insert = (store: Store, table: string, values: object) =>
		store.run(
			`INSERT INTO "${table}" (${Object.keys(values)
				.map((key) => `"${key}"`)
				.join(", ")}) VALUES (${Object.values(values)
				.map((value) => `'${value}'`)
				.join(", ")})`,
		);

	describe(`the casing of the database, on ${dialect}`, () => {
		const casedOf = (keys: readonly string[]) =>
			make("user", {
				id: (text as Any)().primaryKey(),
				...Object.fromEntries(
					[...keys, "createdAt", "updatedAt", "deletedAt"].map((key) => [
						key,
						(text as Any)(),
					]),
				),
			});
		const V1 = entity("User", ["fullName", "taxId"]);
		const created = async () => {
			const store = await open[dialect]("snake_case");
			await migrate(
				store,
				{ User: V1 },
				{ tables: { User: casedOf(["fullName", "taxId"]) } },
			);
			return store;
		};

		it("adds a key to the column the casing names", async () => {
			const store = await created();
			const keys = ["fullName", "taxId", "nickName"];
			const User = entity("User", keys, [], ["nickName"]);
			const tables = { User: casedOf(keys) };
			await migrate(store, { User }, { from: { User: V1 }, tables });
			expect(await store.columns("user")).toEqual([
				"id",
				"full_name",
				"tax_id",
				"created_at",
				"updated_at",
				"deleted_at",
				"nick_name",
			]);
			const { Users } = appOf(store, { User }, { tables }).repositories;
			await Users.create({ fullName: "Ana", taxId: "1", nickName: "A" });
			expect(await Users.findMany({})).toHaveLength(1);
		});

		it("makes the column of a new unique key unique, not a constant", async () => {
			const store = await created();
			const User = entity("User", ["fullName", "taxId"], ["taxId"]);
			const tables = { User: casedOf(["fullName", "taxId"]) };
			await migrate(store, { User }, { from: { User: V1 }, tables });
			expect(await store.uniques()).toEqual([
				"user: user_tax_id_unique (tax_id)",
			]);
			const { Users } = appOf(store, { User }, { tables }).repositories;
			await Users.create({ fullName: "Ana", taxId: "1" });
			await Users.create({ fullName: "Bia", taxId: "2" });
			await expect(
				insert(store, "user", { id: "x", full_name: "C", tax_id: "2" }),
			).rejects.toThrow();

			await migrate(store, { User: V1 }, { from: { User }, tables });
			expect(await store.uniques()).toEqual([]);
		});

		it("finds the unique index createTables made under the name of the key", async () => {
			const store = await open[dialect]("snake_case");
			const User = entity("User", ["taxId"], ["taxId"]);
			const table = make("user", {
				id: (text as Any)().primaryKey(),
				taxId: (text as Any)().unique(),
				createdAt: (text as Any)(),
				updatedAt: (text as Any)(),
				deletedAt: (text as Any)(),
			});
			await migrate(store, { User }, { tables: { User: table } });
			expect(await store.uniques()).toEqual([
				"user: user_taxId_unique (tax_id)",
			]);
			await migrate(
				store,
				{ User: entity("User", ["taxId"]) },
				{ from: { User }, tables: { User: casedOf(["taxId"]) } },
			);
			expect(await store.uniques()).toEqual([]);
		});

		it("renames the column and keeps its values", async () => {
			const store = await created();
			await insert(store, "user", { id: "1", full_name: "Ana", tax_id: "1" });
			class User extends entityOf(
				blueprintOf((ctx) => ({
					legalName: ctx.string.with({ renamedFrom: "fullName" } as Any),
					taxId: ctx.string,
				})),
				{ name: "User" },
			) {}
			await migrate(
				store,
				{ User },
				{
					from: { User: V1 },
					tables: { User: casedOf(["legalName", "taxId"]) },
				},
			);
			expect(await store.columns("user")).not.toContain("full_name");
			expect(await store.rows(`SELECT legal_name FROM "user"`)).toEqual([
				{ legal_name: "Ana" },
			]);
		});

		it("keeps the column of a removed key, whose name is not certain, and says so", async () => {
			const store = await created();
			const User = entity("User", ["fullName"]);
			const run = {
				from: { User: V1 },
				tables: { User: casedOf(["fullName"]) },
			};
			await migrate(store, { User }, run);
			expect(await store.columns("user")).toContain("tax_id");
			const report = await migrate(
				store,
				{ User },
				{ ...run, destructive: true },
			);
			expect(await store.columns("user")).toContain("tax_id");
			expect(report.entities.User.notes[0]).toContain('"tax_id" may be');
		});
	});

	describe(`removed keys, on ${dialect}`, () => {
		const V1 = entity("User", ["name", "taxId"], ["taxId"]);
		const V2 = entity("User", ["name"]);
		const tableOf = (name: string) =>
			make("user", {
				...identity(),
				name: (text as Any)("name"),
				taxId: (text as Any)(name),
			});
		const after = make("user", { ...identity(), name: (text as Any)("name") });
		const remove = async (name: string) => {
			const store = await open[dialect]();
			await migrate(store, { User: V1 }, { tables: { User: tableOf(name) } });
			const report = await migrate(
				store,
				{ User: V2 },
				{ from: { User: V1 }, tables: { User: after }, destructive: true },
			);
			return { store, report };
		};

		it("drops the column named as the key, with its unique index", async () => {
			const { store, report } = await remove("taxId");
			expect(await store.columns("user")).not.toContain("taxId");
			expect(await store.uniques()).toEqual([]);
			expect(report.entities.User.notes).toBeUndefined();
		});

		it("says so in the report when no column has a name of the key", async () => {
			const { store, report } = await remove("fiscal number");
			expect(await store.columns("user")).toContain("fiscal number");
			expect(report.entities.User.notes).toHaveLength(1);
			expect(report.entities.User.notes[0]).toContain('no column "taxId"');
		});

		it("never drops a column by a guess at its name", async () => {
			const store = await open[dialect]();
			await migrate(
				store,
				{ User: V1 },
				{ tables: { User: tableOf("document") } },
			);
			await store.run(`ALTER TABLE "user" ADD COLUMN tax_id text`);
			const before = await store.columns("user");
			const report = await migrate(
				store,
				{ User: V2 },
				{ from: { User: V1 }, tables: { User: after }, destructive: true },
			);
			expect(await store.columns("user")).toEqual(before);
			expect(report.entities.User.notes[0]).toContain("migration of your own");
		});

		it("keeps a column that another key uses, and its unique index", async () => {
			const store = await open[dialect]();
			const before = entity("User", ["name", "note"], ["note"]);
			await migrate(store, { User: before });
			await insert(store, "user", {
				id: "1",
				name: "Ana",
				note: "kept",
				createdAt: "x",
			});
			const User = entity("User", ["name", "comment"], ["comment"]);
			const table = drizzleTableOf(User, {
				dialect,
				overrides: { comment: { name: "note" } as Any },
			});
			const report = await migrate(
				store,
				{ User },
				{ from: { User: before }, tables: { User: table }, destructive: true },
			);
			expect(await store.rows(`SELECT note FROM "user"`)).toEqual([
				{ note: "kept" },
			]);
			expect(await store.uniques()).toHaveLength(1);
			expect(report.entities.User.notes[0]).toContain("another key uses it");
		});
	});

	describe(`the unique keys of a created table, on ${dialect}`, () => {
		const table = () =>
			make("user", { ...identity(), email: (text as Any)("email") });
		const V1 = entity("User", ["email"]);
		const User = entity("User", ["email"], ["email"]);

		it("has those its Drizzle table does not declare, with a lock or without", async () => {
			for (const from of [undefined, { User: V1 }]) {
				const store = await open[dialect]();
				const tables = { User: table() };
				await migrate(
					store,
					{ User },
					{ tables, ...(from === undefined ? {} : { from }) },
				);
				expect(await store.uniques()).toEqual([
					"user: user_email_unique (email)",
				]);
				const { Users } = appOf(store, { User }, { tables }).repositories;
				const both = await Promise.allSettled([
					Users.create({ email: "a@b.co" }),
					Users.create({ email: "a@b.co" }),
				]);
				expect(both.map((each) => each.status).sort()).toEqual([
					"fulfilled",
					"rejected",
				]);
			}
		});

		it("has them within the tenant of a scoped repository", async () => {
			const store = await open[dialect]();
			const Scoped = entity("User", ["tenantId", "email"], ["email"]);
			const scoped = make("user", {
				...identity(),
				tenantId: (text as Any)("tenantId"),
				email: (text as Any)("email"),
			});
			await migrate(
				store,
				{ User: Scoped },
				{ tables: { User: scoped }, scope: "tenantId" },
			);
			expect(await store.uniques()).toEqual([
				"user: user_tenantId_email_unique (tenantId, email)",
			]);
		});

		/** Its unique indexes leave rows out, or are not on the key as it is. */
		const partial = (name: string) =>
			make(
				"user",
				{ ...identity(), email: (text as Any)("email") },
				(each: Any) => [
					uniqueIndex(name)
						.on(each.email)
						.where(sql`${each.deletedAt} is null`),
					uniqueIndex("lower_email").on(sql`lower(${each.email})`),
				],
			);

		it("has them beside a partial index and one on an expression", async () => {
			for (const existing of [false, true]) {
				const store = await open[dialect]();
				const tables = { User: partial("one_email") };
				if (existing) await migrate(store, { User: V1 }, { tables });
				await migrate(store, { User }, { tables, from: { User: V1 } });
				expect(await store.uniques()).toContain(
					"user: user_email_unique (email)",
				);
			}
		});

		it("drops its own alone when the key is no longer unique", async () => {
			const store = await open[dialect]();
			const tables = { User: partial("active_email_unique") };
			await migrate(store, { User }, { tables });
			expect(await store.uniques()).toHaveLength(3);
			const report = await migrate(
				store,
				{ User: V1 },
				{ tables, from: { User } },
			);
			const left = await store.uniques();
			expect(left).toHaveLength(2);
			expect(left).toContain("user: active_email_unique (email)");
			expect(report.entities.User.notes[0]).toContain("active_email_unique");
		});

		it("has them when another entity needs the table, in one transaction", async () => {
			const Author = entity("Author", ["email"], ["email"]);
			const Book = entity("Book", ["title", "author"]);
			const author = make("author", {
				...identity(),
				email: (text as Any)("email"),
			});
			const book = make("book", {
				...identity(),
				title: (text as Any)("title"),
				author: (text as Any)("author").references(() => author.id),
			});
			const tables = { Author: author, Book: book };
			const store = await open[dialect]();
			const app = appOf(store, { Author, Book }, { tables });
			await app.migrate({ mode: "apply", entities: ["Book"] });
			const unique = ["author: author_email_unique (email)"];
			expect(await store.uniques()).toEqual(unique);
			await app.migrate({ mode: "apply" });
			expect(await store.uniques()).toEqual(unique);

			// A failure leaves neither the tables nor the index.
			const other = await open[dialect]();
			await other.run(
				`CREATE TABLE "taken" (id text); CREATE INDEX "by_title" ON "taken" (id)`,
			);
			const clash = make(
				"book",
				{ ...identity(), author: (text as Any)("author") },
				(each: Any) => [
					(dialect === "sqlite" ? lite : (pg as Any))
						.index("by_title")
						.on(each.author),
				],
			);
			await expect(
				migrate(
					other,
					{ Book: entity("Book", ["author"], ["author"]) },
					{ tables: { Book: clash } },
				),
			).rejects.toThrow();
			expect(await other.columns("book")).toEqual([]);
		});

		it("writes them to the file too", async () => {
			const store = await open[dialect]();
			const folder = await mkdtemp(join(tmpdir(), "afora-columns-"));
			const file = join(folder, "0001.sql");
			try {
				await migrate(
					store,
					{ User },
					{ tables: { User: table() }, options: { migrations: { file } } },
				);
				for (const statement of (await readFile(file, "utf8")).split(
					"--> statement-breakpoint",
				))
					await store.run(statement);
			} finally {
				await rm(folder, { recursive: true });
			}
			expect(await store.uniques()).toEqual([
				"user: user_email_unique (email)",
			]);
		});

		it("indexes a unique key added to a table that exists", async () => {
			const store = await open[dialect]();
			await migrate(store, { User: V1 });
			const Wider = entity("User", ["email", "code"], ["code"], ["code"]);
			await migrate(store, { User: Wider }, { from: { User: V1 } });
			expect(await store.uniques()).toEqual(["user: user_code_unique (code)"]);
		});
	});

	describe(`unique indexes of the same name, on ${dialect}`, () => {
		// Both keys give the name "user_account_email_unique".
		const User = entity("User", ["account_email"], ["account_email"]);
		const Plain = entity("UserAccount", ["email"]);
		const UserAccount = entity("UserAccount", ["email"], ["email"]);
		const first = "user: user_account_email_unique (account_email)";
		const distinct = distinctUniqueNameOf("user_account", ["email"]);
		const second = `user_account: ${distinct} (email)`;

		it("gives the second table an index of its own, and drops that alone", async () => {
			const store = await open[dialect]();
			await migrate(store, { User, UserAccount: Plain });
			expect(await store.uniques()).toEqual([first]);
			const wide = { User, UserAccount };
			await migrate(store, wide, { from: { User, UserAccount: Plain } });
			expect(await store.uniques()).toEqual([first, second]);
			await insert(store, "user_account", {
				id: "1",
				email: "a",
				createdAt: "x",
			});
			await expect(
				insert(store, "user_account", { id: "2", email: "a", createdAt: "x" }),
			).rejects.toThrow();

			await migrate(store, { User, UserAccount: Plain }, { from: wide });
			expect(await store.uniques()).toEqual([first]);
		});

		it("never drops the index of another table", async () => {
			const store = await open[dialect]();
			await migrate(store, { User, UserAccount: Plain });
			// The second never got its index, as before this version.
			await migrate(
				store,
				{ User, UserAccount: Plain },
				{ from: { User, UserAccount } },
			);
			expect(await store.uniques()).toEqual([first]);
		});

		it("tells them apart in one file", async () => {
			const store = await open[dialect]();
			const folder = await mkdtemp(join(tmpdir(), "afora-columns-"));
			const file = join(folder, "0001.sql");
			try {
				const before = {
					User: entity("User", ["account_email"]),
					UserAccount: Plain,
				};
				await migrate(store, before);
				await migrate(
					store,
					{ User, UserAccount },
					{ from: before, options: { migrations: { file } } },
				);
				for (const statement of (await readFile(file, "utf8")).split(
					"--> statement-breakpoint",
				))
					await store.run(statement);
			} finally {
				await rm(folder, { recursive: true });
			}
			expect(await store.uniques()).toEqual([first, second]);
		});

		it("refuses when the other name is taken too", async () => {
			const store = await open[dialect]();
			await migrate(store, { User, UserAccount: Plain });
			await store.run(`CREATE INDEX "${distinct}" ON "user" ("createdAt")`);
			const error = await migrate(
				store,
				{ User, UserAccount },
				{ from: { User, UserAccount: Plain } },
			).catch((thrown: Error) => thrown);
			expect(error.message).toContain('"user_account_email_unique"');
			expect(await store.uniques()).toEqual([first]);
		});
	});

	describe(`a column the table lacks, on ${dialect}`, () => {
		const V1 = entity("Note", ["body"]);
		const Note = entity("Note", ["body", "mood"], [], ["mood"]);
		const stored = async () => {
			const store = await open[dialect]();
			await migrate(store, { Note: V1 });
			await insert(store, "note", { id: "1", body: "hi", createdAt: "x" });
			return store;
		};

		it("is refused when the plan does not add it, naming the lock", async () => {
			const folder = await mkdtemp(join(tmpdir(), "afora-columns-"));
			const file = join(folder, "0001.sql");
			try {
				// No lock, and one written after the change: neither has the change.
				for (const options of [
					{},
					{ createTables: undefined },
					{ migrations: { file } },
				])
					for (const from of [undefined, { Note }]) {
						const store = await stored();
						const before = await store.columns("note");
						const error = await migrate(
							store,
							{ Note },
							{ options, ...(from === undefined ? {} : { from }) },
						).catch((thrown: Error) => thrown);
						expect(error.name).toBe("InvalidRepositoryDeclaration");
						expect(error.message).toContain('has no column "mood"');
						expect(error.message).toContain("afora schema lock");
						expect(await store.columns("note")).toEqual(before);
					}
				expect(await Bun.file(file).exists()).toBe(false);
			} finally {
				await rm(folder, { recursive: true });
			}
		});

		it("of another entity over the table is added by migrating that one first", async () => {
			const store = await open[dialect]();
			const Cat = entity("Cat", ["name"]);
			const Dog = entity("Dog", ["name", "bark"], [], ["bark"]);
			const pet = (keys: readonly string[]) =>
				make("pet", {
					...identity(),
					...Object.fromEntries(keys.map((key) => [key, (text as Any)(key)])),
				});
			await migrate(store, { Cat }, { tables: { Cat: pet(["name"]) } });
			const shared = pet(["name", "bark"]);
			const app = appOf(
				store,
				{ Cat, Dog },
				{ tables: { Cat: shared, Dog: shared } },
			);
			const lock = lockOf({ Cat, Dog: entity("Dog", ["name"]) });
			await expect(app.migrate({ mode: "apply", lock })).rejects.toThrow(
				"entities: [",
			);
			await app.migrate({ mode: "apply", lock, entities: ["Dog"] });
			await app.migrate({ mode: "apply", lock });
			expect(await store.columns("pet")).toContain("bark");
		});

		it("is added with the lock of the shape the table has", async () => {
			const store = await stored();
			await migrate(store, { Note }, { from: { Note: V1 } });
			expect(await store.columns("note")).toContain("mood");
		});

		it("is left to a migration of your own when the lock does not record it", async () => {
			const Timed = class extends entityOf(
				blueprintOf((ctx) => ({ body: ctx.string })),
				{
					name: "Note",
					versioned: true,
					expires: { after: { hours: 1 } },
				} as Any,
			) {} as Any;
			const error = await migrate(
				await stored(),
				{ Note: Timed },
				{ from: { Note: V1 } },
			).catch((thrown: Error) => thrown);
			expect(error.message).toMatch(/"version"/);
			expect(error.message).toMatch(/"expiresAt"/);
			expect(error.message).toContain("a migration of your own");
			expect(error.message).not.toContain("afora schema lock");
		});

		it("is not one the database generates, virtual or stored", async () => {
			const generated = (each: "virtual" | "stored") =>
				dialect === "sqlite"
					? (text as Any)(each).generatedAlwaysAs(sql`upper("body")`, {
							mode: each,
						})
					: (text as Any)(each).generatedAlwaysAs(sql`upper("body")`);
			const table = make("note", {
				...identity(),
				body: (text as Any)("body"),
				virtual: generated("virtual"),
				stored: generated("stored"),
			});
			const run = { tables: { Note: table } };
			const store = await open[dialect]();
			await migrate(store, { Note: V1 }, run);
			await migrate(store, { Note: V1 }, run);

			const existing = await open[dialect]();
			const kind = dialect === "sqlite" ? "VIRTUAL" : "STORED";
			await existing.run(
				`CREATE TABLE "note" ("id" text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "body" text, "virtual" text GENERATED ALWAYS AS (upper("body")) ${kind}, "stored" text GENERATED ALWAYS AS (upper("body")) STORED)`,
			);
			await migrate(existing, { Note: V1 }, run);
			await migrate(existing, { Note: V1 }, run);
			await insert(existing, "note", { id: "1", body: "hi" });
			expect(
				await existing.rows(`SELECT "virtual", "stored" FROM "note"`),
			).toEqual([{ virtual: "HI", stored: "HI" }]);
		});

		it("is an error in a read, also with no migrate, and never a value", async () => {
			const store = await stored();
			const app = appOf(
				store,
				{ Note },
				{ options: { migrations: undefined, createTables: undefined } },
			);
			for (const read of [
				() => app.repositories.Notes.findMany({}),
				() => app.migrate({ mode: "check", lock: lockOf({ Note: V1 }) }),
			]) {
				await expect(read()).rejects.toThrow("mood");
				await expect(read()).rejects.toThrow("The table lacks a column");
			}
			const provider = drizzleProvider({
				db: store.db,
				tables: {
					Note: make("note", {
						...identity(),
						rank:
							dialect === "sqlite" ? lite.integer("body") : pg.integer("body"),
						mood: (text as Any)("mood"),
					}),
				},
			} as DrizzleProviderOptions);
			await expect(
				provider.increment?.(
					{ entity: Note, name: "Notes", unique: ["id"], env: {} } as Any,
					"1",
					{ rank: 1 },
				) as Promise<unknown>,
			).rejects.toThrow("mood");
		});
	});

	describe(`the default of an added column, on ${dialect}`, () => {
		it("fills the rows with an SQL default, and with a value as the column stores it", async () => {
			const store = await open[dialect]();
			const V1 = entity("User", ["name"]);
			const before = make("user", {
				...identity(),
				name: (text as Any)("name"),
			});
			await migrate(store, { User: V1 }, { tables: { User: before } });
			await insert(store, "user", { id: "1", name: "Ana" });
			const date = new Date(1_000_000_000_000);
			const table = make("user", {
				...identity(),
				name: (text as Any)("name"),
				region: (text as Any)("region").notNull().default(sql`'eu'`),
				since:
					dialect === "sqlite"
						? lite.integer("since", { mode: "timestamp" }).default(date)
						: pg.timestamp("since", { withTimezone: true }).default(date),
			});
			const User = entity(
				"User",
				["name", "region", "since"],
				[],
				["region", "since"],
			);
			const provider = drizzleProvider({
				db: store.db,
				tables: { User: table },
				migrations: "apply",
			});
			const change = {
				entity: "User",
				class: "automatic",
				satisfied: true,
				destructive: false,
				change: "added-optional",
			} as const;
			await provider.migrate?.(
				{ entity: User, name: "Users", unique: ["id"], env: {} } as Any,
				{
					entity: "User",
					destructive: false,
					changes: [
						{ ...change, key: "region" },
						{ ...change, key: "since" },
					],
				},
			);
			const seconds =
				dialect === "sqlite" ? "since" : "extract(epoch from since)::int";
			expect(
				await store.rows(`SELECT region, ${seconds} AS since FROM "user"`),
			).toEqual([{ region: "eu", since: 1_000_000_000 }]);
		});
	});
}

describe("the 63 bytes Postgres keeps of a name", () => {
	const One = "externalReferenceIdentifierOfTheInvoice";
	const Two = "externalReferenceIdentifierOfTheContract";
	const lockOf = (Agreement: Any) =>
		schemaLockOf(
			applicationOf({ name: "x", entities: { Agreement } }).describe(),
		);
	const appOf = (store: Store, Agreement: Any, name: string): Any => {
		const provider = drizzleProvider({
			db: store.db,
			tables: {
				Agreement: drizzleTableOf(Agreement, { dialect: "postgres", name }),
			},
			migrations: "apply",
			createTables: true,
		});
		return applicationOf({
			name: "x",
			entities: { Agreement },
			repositories: {
				Agreements: repositoryOf({
					entity: Agreement,
					provider,
					actions: ["create", "findMany"],
				}),
			},
		});
	};

	it("indexes two keys whose names differ after them, and drops one alone", async () => {
		const store = await open.postgres();
		const name = "customer_subscription_agreement";
		const None = entity("Agreement", [One, Two]);
		const Both = entity("Agreement", [One, Two], [One, Two]);
		await appOf(store, None, name).migrate({ mode: "apply" });
		const app = appOf(store, Both, name);
		await app.migrate({ mode: "apply", lock: lockOf(None) });
		expect(await store.uniques()).toHaveLength(2);

		const { Agreements } = app.repositories;
		await Agreements.create({ [One]: "a", [Two]: "a" });
		const error = await Agreements.create({ [One]: "b", [Two]: "a" }).catch(
			(thrown: Any) => thrown,
		);
		expect(error.details.key).toBe(Two);

		const First = entity("Agreement", [One, Two], [One]);
		await appOf(store, First, name).migrate({
			mode: "apply",
			lock: lockOf(Both),
		});
		expect(await store.uniques()).toEqual([
			`${name}: ${distinctUniqueNameOf(name, [One])} (${One})`,
		]);
	});

	it("finds a table whose name is longer", async () => {
		const store = await open.postgres();
		const app = appOf(store, entity("Agreement", ["note"]), "é".repeat(40));
		await app.migrate({ mode: "apply" });
		await app.migrate({ mode: "apply" });
		expect(await store.columns("é".repeat(31))).toContain("note");
	});
});

describe("one provider over two schemas of the search_path", () => {
	it("keeps a journal in each", async () => {
		const V1 = entity("User", ["name"]);
		const V2 = entity("User", ["name", "email"], [], ["email"]);
		for (const createTables of [false, true]) {
			const store = await open.postgres();
			await store.run("CREATE SCHEMA tenant");
			for (const schema of ["public", "tenant"])
				await store.run(
					`CREATE TABLE ${schema}."user" (id text PRIMARY KEY, name text, "createdAt" text, "updatedAt" text, "deletedAt" text)`,
				);
			const provider = drizzleProvider({
				db: store.db,
				tables: { User: drizzleTableOf(V2, { dialect: "postgres" }) },
				migrations: "apply",
				...(createTables ? { createTables } : {}),
			} as DrizzleProviderOptions);
			const app: Any = applicationOf({
				name: "x",
				entities: { User: V2 },
				repositories: {
					Users: repositoryOf({
						entity: V2,
						provider,
						actions: ["findMany"],
					}),
				},
			} as Any);
			const lock = schemaLockOf(
				applicationOf({ name: "x", entities: { User: V1 } }).describe(),
			);
			const applied: boolean[] = [];
			for (const path of ["public", "tenant, public", "public"]) {
				await store.run(`SET search_path TO ${path}`);
				const report = await app.migrate({ mode: "apply", lock });
				applied.push(report.entities.User.alreadyApplied);
			}
			expect(applied).toEqual([false, false, true]);
			expect(
				await store.rows(
					"SELECT table_schema FROM information_schema.columns WHERE table_name = 'user' AND column_name = 'email' ORDER BY 1",
				),
			).toEqual([{ table_schema: "public" }, { table_schema: "tenant" }]);
		}
	});
});

describe("an upsert under a casing", () => {
	for (const dialect of ["sqlite", "postgres"] as const)
		it(`replaces an expired row, on ${dialect}`, async () => {
			const store = await open[dialect]("snake_case");
			await store.run(
				`CREATE TABLE "quota" ("id" text PRIMARY KEY, "used_count" integer, "expires_at" text)`,
			);
			const { text, integer } = (dialect === "sqlite" ? lite : pg) as typeof pg;
			const make = (
				dialect === "sqlite" ? lite.sqliteTable : pg.pgTable
			) as Any;
			const provider = drizzleProvider({
				db: store.db,
				tables: {
					Quota: make("quota", {
						id: text().primaryKey(),
						usedCount: integer(),
						expiresAt: text(),
					}),
				},
			});
			const context = {
				entity: entity("Quota", []),
				name: "Quotas",
				unique: ["id"],
				env: {},
				expiry: { key: "expiresAt" },
			} as Any;
			const add = (day: number) =>
				provider.increment?.(context, "a", { usedCount: 1 }, {
					create: { usedCount: 1, expiresAt: `2026-01-0${day + 1}` },
					now: `2026-01-0${day}`,
				} as Any) as Promise<Any>;
			expect((await add(1)).usedCount).toBe(1);
			expect((await add(1)).usedCount).toBe(2);
			expect(await add(3)).toEqual({
				id: "a",
				usedCount: 1,
				expiresAt: "2026-01-04",
			});
		});
});

describe("a column whose name differs in the case alone", () => {
	const V1 = entity("User", ["name", "email"]);
	const Unique = entity("User", ["name", "email"], ["email"]);
	const NameOnly = entity("User", ["name"]);
	const tableOf = (make: Any, text: Any, keys: readonly string[]) =>
		make(
			"user",
			Object.fromEntries(
				["id", "createdAt", "updatedAt", "deletedAt", ...keys].map((key) => [
					key,
					key === "id" ? text(key).primaryKey() : text(key),
				]),
			),
		);
	const migrated = async (
		dialect: "sqlite" | "postgres",
		entities: { from: Any; to: Any },
		{ keys = ["name", "email"], ddl = [] as string[] } = {},
	) => {
		const store = await open[dialect]();
		await store.run(
			`CREATE TABLE "user" ("id" text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "name" text, "Email" text)`,
		);
		for (const each of ddl) await store.run(each);
		await store.run(
			`INSERT INTO "user" ("id", "name", "Email") VALUES ('1', 'Ana', 'a@x.y')`,
		);
		const table =
			dialect === "sqlite"
				? tableOf(lite.sqliteTable, lite.text, keys)
				: tableOf(pg.pgTable, pg.text, keys);
		const lockOf = (User: Any) =>
			schemaLockOf(
				applicationOf({ name: "case", entities: { User } }).describe(),
			);
		await applicationOf({
			name: "case",
			entities: { User: entities.to },
			repositories: {
				Users: repositoryOf({
					entity: entities.to,
					provider: drizzleProvider({
						db: store.db,
						tables: { User: table },
						migrations: "apply",
					} as DrizzleProviderOptions),
					actions: ["findMany"],
				} as Any),
			},
		} as Any).migrate({
			mode: "apply",
			lock: lockOf(entities.from),
			destructive: true,
		});
		return store;
	};
	const columns = ["id", "createdAt", "updatedAt", "deletedAt", "name"];

	it("gets the index of a new unique key, on sqlite", async () => {
		const store = await migrated("sqlite", { from: V1, to: Unique });
		expect(await store.uniques()).toEqual(["user: user_email_unique (Email)"]);
	});

	it("keeps the unique index it has, and drops it with the key, on sqlite", async () => {
		const ddl = [`CREATE UNIQUE INDEX user_email_unique ON "user" ("Email")`];
		const kept = await migrated("sqlite", { from: V1, to: Unique }, { ddl });
		expect(await kept.uniques()).toEqual(["user: user_email_unique (Email)"]);
		const dropped = await migrated("sqlite", { from: Unique, to: V1 }, { ddl });
		expect(await dropped.uniques()).toEqual([]);
	});

	it("is the column of an added key, on sqlite", async () => {
		const Optional = entity("User", ["name", "email"], [], ["email"]);
		const store = await migrated("sqlite", { from: NameOnly, to: Optional });
		expect(await store.columns("user")).toEqual([...columns, "Email"]);
	});

	it("is dropped with its unique index when the key is removed, on sqlite", async () => {
		const store = await migrated(
			"sqlite",
			{ from: Unique, to: NameOnly },
			{
				keys: ["name"],
				ddl: [`CREATE UNIQUE INDEX user_email_unique ON "user" ("Email")`],
			},
		);
		expect(await store.columns("user")).toEqual(columns);
	});

	it("is renamed with its values and its unique index, on sqlite", async () => {
		class User extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.string,
				contact: ctx.string.with({ renamedFrom: "email" } as Any),
			})),
			{ name: "User", unique: ["contact"] },
		) {}
		const store = await migrated(
			"sqlite",
			{ from: Unique, to: User },
			{
				keys: ["name", "contact"],
				ddl: [`CREATE UNIQUE INDEX user_email_unique ON "user" ("Email")`],
			},
		);
		expect(await store.columns("user")).toEqual([...columns, "contact"]);
		expect(await store.rows(`SELECT contact FROM "user"`)).toEqual([
			{ contact: "a@x.y" },
		]);
		expect(await store.uniques()).toEqual([
			"user: user_email_unique (contact)",
		]);
	});

	it("is another column on postgres", async () => {
		const Optional = entity("User", ["name", "email"], [], ["email"]);
		const added = await migrated("postgres", { from: NameOnly, to: Optional });
		expect(await added.columns("user")).toEqual([...columns, "Email", "email"]);
		await expect(
			migrated("postgres", { from: V1, to: Unique }),
		).rejects.toThrow('has no column "email"');
		const removed = await migrated(
			"postgres",
			{ from: V1, to: NameOnly },
			{ keys: ["name"] },
		);
		expect(await removed.columns("user")).toEqual([...columns, "Email"]);
	});
});

describe("SQLite", () => {
	it("reads a numeric bigint without losing digits", async () => {
		const store = await open.sqlite();
		await store.run(`CREATE TABLE "account" ("id" text, "total" numeric)`);
		await store.run(`INSERT INTO "account" VALUES ('a', 9007199254740993)`);
		const provider = drizzleProvider({
			db: store.db,
			tables: {
				Account: lite.sqliteTable("account", {
					id: lite.text().primaryKey(),
					total: lite.numeric({ mode: "bigint" }),
				}),
			},
		});
		const context = {
			entity: entity("Account", []),
			name: "Accounts",
			unique: ["id"],
			env: {},
		} as Any;
		expect(await provider.findOne(context)).toEqual({
			id: "a",
			total: 9007199254740993n,
		});
	});

	it("migrates through a driver that gives rows as arrays, each plan once", async () => {
		const sqlite = new Database(":memory:");
		const all = (query: string) => sqlite.query(query).all() as Any[];
		for (const [name, column] of [
			["user", "account_email"],
			["user_account", "email"],
		])
			sqlite.run(
				`CREATE TABLE "${name}" ("id" text PRIMARY KEY, "${column}" text, "old" text, "createdAt" text, "updatedAt" text, "deletedAt" text)`,
			);
		sqlite.run(
			`CREATE UNIQUE INDEX "user_account_email_unique" ON "user" ("account_email")`,
		);
		const store = {
			get db() {
				return drizzleProxy(async (query, params, method) => {
					const statement = sqlite.prepare(query);
					if (method === "run") {
						statement.run(...(params as Any));
						return { rows: [] };
					}
					const rows = statement.values(...(params as Any));
					return { rows: method === "get" ? (rows[0] as Any) : rows };
				});
			},
		} as Any;
		const V1 = entity("UserAccount", ["email", "old"]);
		const V2 = entity("UserAccount", ["email", "note"], ["email"], ["note"]);
		const run = {
			entities: { UserAccount: V2 },
			tables: {
				UserAccount: lite.sqliteTable(
					"user_account",
					Object.fromEntries(
						["id", "email", "note", "createdAt", "updatedAt", "deletedAt"].map(
							(key) => [key, lite.text()],
						),
					),
				),
			},
			from: { UserAccount: V1 },
		};
		const migrate = (): Promise<Any> =>
			applicationOf({
				name: "columns",
				entities: run.entities,
				repositories: {
					UserAccounts: repositoryOf({
						entity: V2,
						provider: drizzleProvider({
							db: store.db,
							tables: run.tables,
							migrations: "apply",
						} as DrizzleProviderOptions),
						actions: ["findMany"],
					} as Any),
				},
			} as Any).migrate({
				mode: "apply",
				destructive: true,
				lock: schemaLockOf(
					applicationOf({ name: "columns", entities: run.from }).describe(),
				),
			} as Any);
		expect((await migrate()).entities.UserAccount).toMatchObject({
			alreadyApplied: false,
		});
		expect(
			all(`PRAGMA table_info("user_account")`).map((each) => each.name),
		).toEqual(["id", "email", "createdAt", "updatedAt", "deletedAt", "note"]);
		const own = distinctUniqueNameOf("user_account", ["email"]);
		expect(
			all(`PRAGMA index_list("user_account")`).map((each) => each.name),
		).toContain(own);
		expect((await migrate()).entities.UserAccount).toMatchObject({
			alreadyApplied: true,
		});
	});
});
