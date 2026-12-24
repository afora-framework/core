import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	RepositoryUniqueViolation,
	TenantMismatch,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { getTableColumns } from "drizzle-orm";
import { drizzle as sqliteDrizzle } from "drizzle-orm/bun-sqlite";
import {
	customType,
	integer as pgInteger,
	pgTable,
	text as pgText,
} from "drizzle-orm/pg-core";
import { drizzle as pgDrizzle } from "drizzle-orm/pglite";
import {
	getTableConfig,
	integer,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";
import { drizzleProvider, drizzleTableOf } from "./index";
import { violatedKey } from "./provider";

class Plain extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.optionalOf(ctx.string),
		name: ctx.optionalOf(ctx.string),
		visits: ctx.optionalOf(ctx.integer),
	})),
	{ name: "Plain", unique: ["email"], versioned: true },
) {}

class Note extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		email: ctx.string,
		name: ctx.string,
		visits: ctx.optionalOf(ctx.integer),
	})),
	{ name: "Note", unique: ["email"], versioned: true },
) {}

const contextOf = (
	entity: unknown,
	name: string,
	scope?: { key: string; value?: string | number },
) =>
	({
		entity,
		name,
		unique: ["id", "email"],
		...(scope ? { scope } : {}),
		env: {},
	}) as unknown as RepositoryContext;

const failure = async (work: Promise<unknown>) => {
	try {
		await work;
	} catch (error) {
		return error;
	}
	return undefined;
};

/** The statements a database logs. */
function logger(into: string[]) {
	return { logQuery: (query: string) => void into.push(query) };
}

describe("the SQL of a repository without scope (#352)", () => {
	it("is what it was before scopes existed", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE plain (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
		);
		const sent: string[] = [];
		const provider = drizzleProvider({
			db: sqliteDrizzle(sqlite, { logger: logger(sent) }),
			tables: {
				Plain: sqliteTable("plain", {
					id: text("id").primaryKey(),
					email: text("email").unique(),
					name: text("name"),
					visits: integer("visits"),
					version: integer("version"),
					deletedAt: text("deletedAt"),
					expiresAt: text("expiresAt"),
				}),
			},
		});
		const context = contextOf(Plain, "Plain");
		await provider.insert(context, { id: "a", email: "a@x", version: 1 });
		await provider.update(context, { id: "a", email: "b@x", version: 2 });
		await provider.update(
			context,
			{ id: "a", email: "c@x", version: 3 },
			{ expectedVersion: 2 },
		);
		await provider.increment?.(context, "a", { visits: 1 });
		await provider.increment?.(
			context,
			"a",
			{ visits: 1 },
			{ create: { id: "a" } },
		);
		await provider.remove(context, "a");
		expect(sent).toMatchSnapshot();
	});

	it("keeps the column constraint and adds no index (#352)", () => {
		for (const dialect of ["sqlite", "postgres"] as const) {
			const table = drizzleTableOf(Note, { dialect, name: "notes" });
			const columns = (
				table as unknown as Record<string, { isUnique: boolean }>
			).email;
			expect(columns?.isUnique).toBe(true);
		}
	});
});

describe("drizzleTableOf with a scope (#352)", () => {
	it("makes each unique key unique within its tenant, the id staying global", () => {
		for (const dialect of ["sqlite", "postgres"] as const) {
			const table = drizzleTableOf(Note, {
				dialect,
				name: "notes",
				scope: "tenantId",
			}) as unknown as Record<string, { isUnique: boolean }>;
			expect(table.email?.isUnique).toBe(false);
			expect(table.id?.isUnique).toBe(false);
		}
	});

	it("names a scope that is not a key", () => {
		expect(() =>
			drizzleTableOf(Note, { dialect: "sqlite", scope: "missing" }),
		).toThrow();
	});
});

const backends = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT, email TEXT, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
		);
		sqlite.run("CREATE UNIQUE INDEX notes_t_e ON notes (tenantId, email)");
		sqlite.run(
			"CREATE TABLE counted (id TEXT PRIMARY KEY, tenantId INTEGER, email TEXT, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
		);
		const sent: string[] = [];
		const columns = {
			id: text("id").primaryKey(),
			email: text("email"),
			name: text("name"),
			visits: integer("visits"),
			version: integer("version"),
			deletedAt: text("deletedAt"),
			expiresAt: text("expiresAt"),
		};
		return {
			sent,
			provider: drizzleProvider({
				db: sqliteDrizzle(sqlite, { logger: logger(sent) }),
				tables: {
					Note: sqliteTable("notes", {
						...columns,
						tenantId: text("tenantId"),
					}),
					Counted: sqliteTable("counted", {
						...columns,
						tenantId: integer("tenantId"),
					}),
				},
			}),
		};
	},
	postgres: async () => {
		const client = new PGlite();
		cleanups.push(() => client.close());
		await client.exec(
			`CREATE TABLE notes (id text PRIMARY KEY, "tenantId" text, email text, name text, visits integer, version integer, "deletedAt" text, "expiresAt" text);
			CREATE UNIQUE INDEX notes_t_e ON notes ("tenantId", email);
			CREATE TABLE counted (id text PRIMARY KEY, "tenantId" integer, email text, name text, visits integer, version integer, "deletedAt" text, "expiresAt" text)`,
		);
		const sent: string[] = [];
		const columns = {
			id: pgText("id").primaryKey(),
			email: pgText("email"),
			name: pgText("name"),
			visits: pgInteger("visits"),
			version: pgInteger("version"),
			deletedAt: pgText("deletedAt"),
			expiresAt: pgText("expiresAt"),
		};
		return {
			sent,
			provider: drizzleProvider({
				db: pgDrizzle(client, { logger: logger(sent) }),
				tables: {
					Note: pgTable("notes", { ...columns, tenantId: pgText("tenantId") }),
					Counted: pgTable("counted", {
						...columns,
						tenantId: pgInteger("tenantId"),
					}),
				},
			}),
		};
	},
};
const cleanups: (() => unknown)[] = [];
afterAll(async () => {
	for (const cleanup of cleanups) await cleanup();
});

for (const [dialect, open] of Object.entries(backends)) {
	describe(`scopes on ${dialect} (#352)`, () => {
		const of = (tenant?: string | number) =>
			contextOf(Note, "Note", {
				key: "tenantId",
				...(tenant === undefined ? {} : { value: tenant }),
			});

		it("lets two tenants write the same unique value at once", async () => {
			const { provider } = await open();
			const writes = await Promise.all(
				["one", "two", "three", "four"].flatMap((tenant) => [
					failure(
						provider.insert(of(tenant), {
							id: `${tenant}-a`,
							tenantId: tenant,
							email: "same@x",
							name: "n",
						}),
					),
					failure(
						provider.insert(of(tenant), {
							id: `${tenant}-b`,
							tenantId: tenant,
							email: "same@x",
							name: "n",
						}),
					),
				]),
			);
			// One of each pair wins; the loser names the plain key, not the tenant.
			expect(writes.filter((error) => error === undefined).length).toBe(4);
			const lost = writes.filter(Boolean);
			expect(lost.length).toBe(4);
			for (const error of lost) {
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe(
					"email",
				);
			}
		});

		it("carries the tenant in the statement that writes", async () => {
			const { provider, sent } = await open();
			await provider.insert(of("one"), {
				id: "a",
				tenantId: "one",
				email: "a@x",
				name: "n",
				version: 1,
			});
			sent.length = 0;
			await provider.update(of("one"), {
				id: "a",
				tenantId: "one",
				email: "a@x",
				name: "m",
				version: 2,
			});
			await provider.increment?.(of("one"), "a", { visits: 1 });
			await provider.remove(of("one"), "a");
			const writes = sent.filter((query) => /^(update|delete)/i.test(query));
			expect(writes.length).toBe(3);
			for (const query of writes) expect(query).toMatch(/"tenantId" = /);
		});

		it("takes a tenant of another type than its column as no tenant at all", async () => {
			const { provider } = await open();
			const same = contextOf(class Counted {}, "Counted", {
				key: "tenantId",
				value: "1",
			});
			const right = contextOf(class Counted {}, "Counted", {
				key: "tenantId",
				value: 1,
			});
			await provider.insert(right, {
				id: "a",
				tenantId: 1,
				email: "a@x",
				name: "n",
			});
			const error = await failure(provider.remove(same, "a"));
			expect(error instanceof TenantMismatch).toBe(true);
			expect(
				await failure(
					provider.update(same, {
						id: "a",
						tenantId: 1,
						email: "a@x",
						name: "x",
					}),
				),
			).toBeInstanceOf(TenantMismatch);
			expect(await provider.count(same, { where: { tenantId: "1" } })).toBe(0);
			expect(await provider.count(right, { where: { tenantId: 1 } })).toBe(1);
			await provider.remove(right, "a");
		});
	});
}

describe("a scope that is a key of any id, stored as JSON (#643)", () => {
	class Owned extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{ name: "Owned", change: ["name"], plugins: (ctx) => [ctx.ownable] },
	) {}
	const stores = {
		sqlite: () => sqliteDrizzle(new Database(":memory:")),
		postgres: () => {
			const client = new PGlite();
			cleanups.push(() => client.close());
			return pgDrizzle(client);
		},
	};
	type SqliteDb = ReturnType<typeof stores.sqlite>;
	type PgDb = ReturnType<typeof stores.postgres>;
	for (const dialect of ["sqlite", "postgres"] as const) {
		it(`reads and writes the rows of its tenant only, on ${dialect}`, async () => {
			const db = stores[dialect]();
			const create = `CREATE TABLE owned (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "ownerId" ${dialect === "sqlite" ? "text" : "jsonb"}, name text)`;
			if (dialect === "sqlite") (db as SqliteDb).run(create);
			else await (db as PgDb).execute(create);
			const provider = drizzleProvider({
				db,
				tables: { Owned: drizzleTableOf(Owned, { dialect, scope: "ownerId" }) },
			} as never);
			const of = (value?: string | number) => ({
				...contextOf(Owned, "Owned", {
					key: "ownerId",
					...(value === undefined ? {} : { value }),
				}),
				unique: ["id"],
			});
			const row = (ownerId: string | number, name: string) => ({
				id: `${typeof ownerId}-${ownerId}`,
				createdAt: "2027-01-01T00:00:00.000Z",
				ownerId,
				name,
			});
			const owners = ["one", "ONE", 1, "1", "true"];
			for (const owner of owners)
				await provider.insert(of(owner), row(owner, "n"));
			for (const owner of owners) {
				const context = of(owner);
				const mine = { where: { ownerId: owner } };
				const read = await provider.findMany(context, mine);
				expect(read.map(({ id }) => id)).toEqual([row(owner, "n").id]);
				await provider.update(context, row(owner, "changed"));
				expect((await provider.findOne(context, mine))?.name).toBe("changed");
				const other = owners.find((item) => item !== owner) as string;
				expect(
					await failure(provider.remove(context, row(other, "n").id)),
				).toBeInstanceOf(TenantMismatch);
			}
			for (const owner of owners)
				await provider.remove(of(owner), row(owner, "n").id);
			expect(await provider.count(of(), {})).toBe(0);
		});
	}
});

describe("the unique index of a scoped table (#352)", () => {
	const indexesOf = (scope?: string) => {
		const table = drizzleTableOf(Note, {
			dialect: "sqlite",
			name: "notes",
			...(scope ? { scope } : {}),
		});
		return getTableConfig(table as never).indexes.map((index) => ({
			name: index.config.name,
			unique: index.config.unique,
			columns: index.config.columns.map((c) => (c as { name: string }).name),
		}));
	};

	it("is (scope, key), and nothing is added without a scope", () => {
		expect(indexesOf()).toEqual([]);
		expect(indexesOf("tenantId")).toEqual([
			{
				name: "notes_tenantId_email_unique",
				unique: true,
				columns: ["tenantId", "email"],
			},
		]);
	});

	it("is what migrate adds for a new unique key, and the plain one is not", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE notes (id TEXT PRIMARY KEY, createdAt TEXT, updatedAt TEXT, deletedAt TEXT, version INTEGER, tenantId TEXT, email TEXT, name TEXT, visits TEXT)",
		);
		const table = drizzleTableOf(Note, {
			dialect: "sqlite",
			name: "notes",
			scope: "tenantId",
			overrides: {
				visits: text("visits"),
				version: integer("version"),
				createdAt: text("createdAt"),
			},
		});
		const provider = drizzleProvider({
			db: sqliteDrizzle(sqlite),
			tables: { Note: table },
			migrations: "apply",
		});
		const plan = {
			entity: "Note",
			destructive: false,
			changes: [
				{
					entity: "Note",
					key: "email",
					change: "unique-added",
					destructive: false,
					automatic: true,
					description: "",
				},
			],
		} as never;
		await provider.migrate?.(
			contextOf(Note, "Note", { key: "tenantId" }),
			plan,
		);
		const names = sqlite
			.query("SELECT name FROM sqlite_master WHERE type = 'index'")
			.all()
			.map((row) => (row as { name: string }).name);
		expect(names).toContain("notes_tenantId_email_unique");
		expect(names).not.toContain("notes_email_unique");
	});

	it("is under a name of its own when the index of another table has the usual one", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE notes (id TEXT PRIMARY KEY, tenant_id TEXT, email TEXT)",
		);
		sqlite.run("CREATE TABLE other (email TEXT)");
		sqlite.run("CREATE INDEX notes_tenant_id_email_unique ON other (email)");
		const provider = drizzleProvider({
			db: sqliteDrizzle(sqlite, { casing: "snake_case" }),
			tables: {
				Note: sqliteTable("notes", {
					id: text().primaryKey(),
					tenantId: text(),
					email: text(),
				}),
			},
			migrations: "apply",
		});
		await provider.migrate?.(contextOf(Note, "Note", { key: "tenantId" }), {
			entity: "Note",
			destructive: false,
			changes: [{ key: "email", change: "unique-added" }],
		} as never);
		const add = (tenant: string) =>
			sqlite.run(
				"INSERT INTO notes (id, tenant_id, email) VALUES (?, ?, 'e')",
				[crypto.randomUUID(), tenant],
			);
		add("one");
		add("two");
		expect(() => add("one")).toThrow("notes.tenant_id, notes.email");
	});
});

/** SQLite with a hook that runs on each statement, just before the driver executes it. */
function hooked(
	ddl: string[],
	hook: (query: string, raw: Database) => void,
	options: Record<string, unknown> = {},
	uniqueEmail = false,
) {
	const raw = new Database(":memory:");
	for (const statement of ddl) raw.run(statement);
	const columns = {
		id: text("id").primaryKey(),
		email: uniqueEmail ? text("email").unique() : text("email"),
		name: text("name"),
		visits: integer("visits"),
		version: integer("version"),
		deletedAt: text("deletedAt"),
		expiresAt: text("expiresAt"),
	};
	const provider = drizzleProvider({
		db: sqliteDrizzle(raw, {
			...options,
			logger: { logQuery: (query: string) => hook(query, raw) },
		} as never),
		tables: {
			Note: sqliteTable("notes", { ...columns, tenantId: text("tenantId") }),
		},
	});
	return { raw, provider };
}
const NOTES =
	"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT, email TEXT, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)";
const as = (tenant?: string | number) =>
	contextOf(Note, "Note", {
		key: "tenantId",
		...(tenant === undefined ? {} : { value: tenant }),
	});
const rowsOf = (raw: Database) =>
	raw.query("SELECT id, tenantId, name, visits FROM notes").all();

describe("a row that changes tenant just before the write (#352)", () => {
	const writes: [
		string,
		(p: ReturnType<typeof hooked>["provider"]) => Promise<unknown>,
	][] = [
		[
			"update",
			(p) =>
				p.update(as("one"), {
					id: "a",
					tenantId: "one",
					email: "e",
					name: "new",
				}),
		],
		["remove", (p) => p.remove(as("one"), "a")],
		[
			"increment",
			(p) => p.increment?.(as("one"), "a", { visits: 1 }) as Promise<unknown>,
		],
		[
			"increment with create",
			(p) =>
				p.increment?.(
					as("one"),
					"a",
					{ visits: 1 },
					{ create: { id: "a", tenantId: "one", email: "e2" } },
				) as Promise<unknown>,
		],
	];
	for (const [name, write] of writes) {
		it(`${name} refuses it and writes nothing`, async () => {
			const { raw, provider } = hooked([NOTES], (query, db) => {
				if (/^(update|delete|insert)/i.test(query))
					db.run("UPDATE notes SET tenantId = 'two'");
			});
			raw.run(
				"INSERT INTO notes (id, tenantId, email, name, visits) VALUES ('a','one','e','old',0)",
			);
			const error = await failure(write(provider));
			expect(error instanceof TenantMismatch).toBe(true);
			expect(rowsOf(raw)).toEqual([
				{ id: "a", tenantId: "two", name: "old", visits: 0 },
			]);
		});
	}

	it("an update that finds the tenant back is written again, once", async () => {
		let updates = 0;
		const { raw, provider } = hooked([NOTES], (query, db) => {
			if (/^update/i.test(query)) {
				updates += 1;
				if (updates === 1) db.run("UPDATE notes SET tenantId = 'two'");
			} else if (/^select/i.test(query) && updates === 1)
				db.run("UPDATE notes SET tenantId = 'one'");
		});
		raw.run(
			"INSERT INTO notes (id, tenantId, email, name) VALUES ('a','one','e','old')",
		);
		await provider.update(as("one"), {
			id: "a",
			tenantId: "one",
			email: "e",
			name: "new",
		});
		expect(rowsOf(raw)).toEqual([
			{ id: "a", tenantId: "one", name: "new", visits: null },
		]);
	});

	it("an update that keeps losing the row throws instead of resolving unwritten", async () => {
		const { raw, provider } = hooked([NOTES], (query, db) => {
			if (/^update/i.test(query)) db.run("UPDATE notes SET tenantId = 'two'");
			else if (/^select/i.test(query))
				db.run("UPDATE notes SET tenantId = 'one'");
		});
		raw.run(
			"INSERT INTO notes (id, tenantId, email, name) VALUES ('a','one','e','old')",
		);
		const error = await failure(
			provider.update(as("one"), {
				id: "a",
				tenantId: "one",
				email: "e",
				name: "new",
			}),
		);
		expect(error instanceof TenantMismatch).toBe(true);
	});

	it("an insert past the check is stopped by the index, naming the plain key", async () => {
		const { raw, provider } = hooked(
			[NOTES, "CREATE UNIQUE INDEX n_t_e ON notes (tenantId, email)"],
			(query, db) => {
				if (/^insert/i.test(query))
					db.run(
						"INSERT OR IGNORE INTO notes (id, tenantId, email) VALUES ('x','one','a@x')",
					);
			},
		);
		const error = await failure(
			provider.insert(as("one"), {
				id: "b",
				tenantId: "one",
				email: "a@x",
				name: "n",
			}),
		);
		expect(error instanceof RepositoryUniqueViolation).toBe(true);
		expect((error as { details: { key: string } }).details.key).toBe("email");
		expect(rowsOf(raw).length).toBe(1);
	});
});

describe("the key a unique violation names (#352)", () => {
	const mapping = () => {
		const table = drizzleTableOf(Note, {
			dialect: "sqlite",
			name: "notes",
			scope: "tenantId",
		});
		return {
			table,
			columns: getTableColumns(table),
			property: {},
			schemaKey: "$v",
			postgres: false,
		} as never;
	};
	it("is the plain key, with snake_case names too", () => {
		const m = mapping();
		for (const message of [
			"UNIQUE constraint failed: notes.tenantId, notes.email",
			"UNIQUE constraint failed: notes.tenant_id, notes.email",
		])
			expect(violatedKey(new Error(message), m, "tenantId")).toBe("email");
	});
	it("is found by the casing of the database", () => {
		const table = sqliteTable("notes", {
			tenant_id: text(),
			tax_id: text(),
		});
		const { dialect } = sqliteDrizzle(new Database(":memory:"), {
			casing: "camelCase",
		}) as unknown as { dialect: never };
		expect(
			violatedKey(
				new Error("UNIQUE constraint failed: notes.tenantId, notes.taxId"),
				{ table, columns: getTableColumns(table) } as never,
				"tenant_id",
				dialect,
			),
		).toBe("tax_id");
	});
	it("is read from the name of the constraint when the driver gives no columns", () => {
		const m = mapping();
		for (const name of [
			"notes_tenantId_email_unique",
			"notes_tenant_id_email_unique",
		]) {
			const error = Object.assign(
				new Error(`duplicate key value violates unique constraint "${name}"`),
				{ code: "23505" },
			);
			expect(violatedKey(error, m, "tenantId")).toBe("email");
		}
	});
});

describe("what a scoped repository refuses (#352)", () => {
	it("compares the tenant exactly: a NOCASE column does not reach another tenant", async () => {
		const { raw, provider } = hooked(
			[
				"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT COLLATE NOCASE, email TEXT, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
			],
			() => {},
		);
		raw.run(
			"INSERT INTO notes (id, tenantId, email, name, visits) VALUES ('a','acme','e','n',0)",
		);
		for (const write of [
			provider.remove(as("ACME"), "a"),
			provider.increment?.(as("ACME"), "a", { visits: 1 }) as Promise<unknown>,
			provider.update(as("ACME"), {
				id: "a",
				tenantId: "ACME",
				email: "e",
				name: "x",
			}),
		])
			expect((await failure(write)) instanceof TenantMismatch).toBe(true);
		expect(rowsOf(raw)).toEqual([
			{ id: "a", tenantId: "acme", name: "n", visits: 0 },
		]);
	});

	it("compares the tenant exactly on reads: a NOCASE column gives no row of another tenant", async () => {
		const { raw, provider } = hooked(
			[
				"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT COLLATE NOCASE, email TEXT, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
			],
			() => {},
		);
		raw.run(
			"INSERT INTO notes (id, tenantId, email, name, visits) VALUES ('a','acme','e','n',0), ('b','ACME','f','m',0)",
		);
		const where = { tenantId: "ACME" };
		const mine = await provider.findMany(as("ACME"), { where });
		expect(mine.map((row) => row.id)).toEqual(["b"]);
		const other = await provider.findOne(as("ACME"), {
			where: { ...where, id: "a" },
		});
		expect(other).toBeUndefined();
		expect(await provider.count(as("ACME"), { where })).toBe(1);
	});

	it("compares the tenant exactly on reads: a citext column the table declares as text gives no row of another tenant", async () => {
		const client = new PGlite({ extensions: { citext } });
		cleanups.push(() => client.close());
		await client.exec(
			`CREATE EXTENSION citext; CREATE TABLE notes (id text PRIMARY KEY, "tenantId" citext, email text, name text);
			INSERT INTO notes VALUES ('a', 'acme', 'e', 'n'), ('b', 'ACME', 'f', 'm');`,
		);
		const provider = drizzleProvider({
			db: pgDrizzle(client),
			tables: {
				Note: pgTable("notes", {
					id: pgText("id").primaryKey(),
					tenantId: pgText("tenantId"),
					email: pgText("email"),
					name: pgText("name"),
				}),
			},
		});
		const where = { tenantId: "ACME" };
		const mine = await provider.findMany(as("ACME"), { where });
		expect(mine.map((row) => row.id)).toEqual(["b"]);
		expect(await provider.count(as("ACME"), { where })).toBe(1);
	});

	it.each([
		["char(8)", "acme", "char(8)"],
		["uuid", "0190A6A0-0000-7000-8000-00000000000A", "uuid"],
	])("reads its own rows over a %s tenant column", async (_, tenant, type) => {
		const client = new PGlite();
		cleanups.push(() => client.close());
		await client.exec(
			`CREATE TABLE notes (id text PRIMARY KEY, "tenantId" ${type}, email text, name text)`,
		);
		const tenantColumn = customType<{ data: string }>({
			dataType: () => type,
		});
		const provider = drizzleProvider({
			db: pgDrizzle(client),
			tables: {
				Note: pgTable("notes", {
					id: pgText("id").primaryKey(),
					tenantId: tenantColumn("tenantId"),
					email: pgText("email"),
					name: pgText("name"),
				}),
			},
		});
		await provider.insert(as(tenant), {
			id: "a",
			tenantId: tenant,
			email: "e",
			name: "n",
		});
		const where = { tenantId: tenant };
		const mine = await provider.findMany(as(tenant), { where });
		expect(mine.map((row) => row.id)).toEqual(["a"]);
		expect(
			(await provider.findOne(as(tenant), { where: { ...where, id: "a" } }))
				?.id,
		).toBe("a");
		expect(await provider.count(as(tenant), { where })).toBe(1);
	});

	it("refuses a citext tenant column", async () => {
		const client = new PGlite({ extensions: { citext } });
		cleanups.push(() => client.close());
		await client.exec(
			'CREATE EXTENSION citext; CREATE TABLE notes (id text PRIMARY KEY, "tenantId" citext, email text, name text)',
		);
		const provider = drizzleProvider({
			db: pgDrizzle(client),
			tables: {
				Note: pgTable("notes", {
					id: pgText("id").primaryKey(),
					tenantId: customType<{ data: string }>({ dataType: () => "citext" })(
						"tenantId",
					),
					email: pgText("email"),
					name: pgText("name"),
				}),
			},
		});
		const error = await failure(provider.count(as("acme")));
		expect(error instanceof InvalidRepositoryDeclaration).toBe(true);
	});

	it("a scoped repository over a table with a global unique key", async () => {
		const { provider } = hooked(
			[
				"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT, email TEXT UNIQUE, name TEXT, visits INTEGER, version INTEGER, deletedAt TEXT, expiresAt TEXT)",
			],
			() => {},
			{},
			true,
		);
		const error = await failure(provider.count(as("one")));
		expect(error instanceof InvalidRepositoryDeclaration).toBe(true);
	});

	it("a scoped repository over a table derived for another scope; an unscoped one is allowed", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT, email TEXT, name TEXT, visits INTEGER, version INTEGER, createdAt TEXT, updatedAt TEXT, deletedAt TEXT)",
		);
		const provider = drizzleProvider({
			db: sqliteDrizzle(sqlite),
			tables: {
				Note: drizzleTableOf(Note, {
					dialect: "sqlite",
					name: "notes",
					scope: "tenantId",
					overrides: {
						createdAt: text("createdAt"),
						version: integer("version"),
					},
				}),
			},
		});
		const other = contextOf(Note, "Note", { key: "name" });
		expect(
			(await failure(provider.count(other))) instanceof
				InvalidRepositoryDeclaration,
		).toBe(true);
		expect(await provider.count(contextOf(Note, "Note"))).toBe(0);
	});

	it("a .unique() override of a scoped key", () => {
		expect(() =>
			drizzleTableOf(Note, {
				dialect: "sqlite",
				scope: "tenantId",
				overrides: { email: text("email").unique() },
			}),
		).toThrow(InvalidRepositoryDeclaration);
	});
});

describe("migrate with a scope (#352)", () => {
	it("adds the column of the scope before the unique index, whatever the order of the plan", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			"CREATE TABLE notes (id TEXT PRIMARY KEY, email TEXT, name TEXT, visits INTEGER, version INTEGER, createdAt TEXT, updatedAt TEXT, deletedAt TEXT)",
		);
		const provider = drizzleProvider({
			db: sqliteDrizzle(sqlite),
			tables: {
				Note: drizzleTableOf(Note, {
					dialect: "sqlite",
					name: "notes",
					scope: "tenantId",
					overrides: {
						createdAt: text("createdAt"),
						version: integer("version"),
					},
				}),
			},
			migrations: "apply",
		});
		const change = (key: string, kind: string) => ({
			entity: "Note",
			key,
			change: kind,
			destructive: false,
			automatic: true,
			description: "",
		});
		await provider.migrate?.(as(), {
			entity: "Note",
			destructive: false,
			changes: [
				change("email", "unique-added"),
				change("tenantId", "added-required"),
			],
		} as never);
		const names = sqlite
			.query("SELECT name FROM sqlite_master WHERE type = 'index'")
			.all()
			.map((row) => (row as { name: string }).name);
		expect(names).toContain("notes_tenantId_email_unique");
	});
});
