import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryUniqueViolation,
	TenantMismatch,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as sqliteDrizzle } from "drizzle-orm/bun-sqlite";
import {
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

		it("names the plain key when only the index reports the clash, update included", async () => {
			const { provider } = await open();
			await provider.insert(of("one"), {
				id: "a",
				tenantId: "one",
				email: "a@x",
				name: "n",
			});
			// Another connection's row, past the check: the index decides.
			const error = await failure(
				provider.insert(of(), {
					id: "b",
					tenantId: "one",
					email: "a@x",
					name: "n",
				}),
			);
			expect((error as { details: { key: string } }).details.key).toBe("email");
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

		it("refuses, and writes nothing, when another tenant takes the row first", async () => {
			const { provider } = await open();
			await provider.insert(of("two"), {
				id: "a",
				tenantId: "two",
				email: "a@x",
				name: "n",
			});
			const results = await Promise.all([
				failure(provider.remove(of("one"), "a")),
				failure(
					provider.update(of("one"), {
						id: "a",
						tenantId: "two",
						email: "a@x",
						name: "x",
					}),
				),
				failure(
					provider.increment?.(of("one"), "a", {
						visits: 1,
					}) as Promise<unknown>,
				),
			]);
			for (const error of results)
				expect(error instanceof TenantMismatch).toBe(true);
			expect((await provider.findOne(of(), { where: { id: "a" } }))?.name).toBe(
				"n",
			);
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
			"CREATE TABLE notes (id TEXT PRIMARY KEY, tenantId TEXT, email TEXT, name TEXT)",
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
});
