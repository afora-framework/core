import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { blueprintOf, entityOf } from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePgProxy } from "drizzle-orm/pg-proxy";
import { drizzle as drizzlePg } from "drizzle-orm/pglite";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";
import { drizzleProvider, drizzleTableOf } from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		name: "Note",
	},
) {}
const context = {
	entity: Note,
	name: "Note",
	unique: ["id"],
	env: {},
} as unknown as RepositoryContext;
const query = { where: { id: "a" }, lock: true } as const;

it("reads FOR UPDATE on Postgres, only with lock (#606)", async () => {
	const sent: string[] = [];
	const tables = { Note: drizzleTableOf(Note, { dialect: "postgres" }) };
	const provider = drizzleProvider({
		db: drizzlePg({
			async query(sql: string) {
				sent.push(sql);
				return { rows: [] };
			},
		} as never),
		tables,
	});
	expect(provider.capabilities.locks).toBe(true);
	await provider.findOne(context, query);
	await provider.findOne(context, { where: query.where });
	expect(sent.map((sql) => / for update$/.test(sql))).toEqual([true, false]);
	// A driver that runs no transaction holds no row.
	const proxy = drizzleProvider({
		db: drizzlePgProxy(async () => ({ rows: [] })),
		tables,
	});
	expect(proxy.capabilities.locks).toBe(false);
});

it("is the plain read on synchronous SQLite, and not offered on an asynchronous one (#606)", async () => {
	const sent: string[] = [];
	const database = new Database(":memory:");
	database.run(
		`CREATE TABLE note (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)`,
	);
	const tables = { Note: drizzleTableOf(Note, { dialect: "sqlite" }) };
	const provider = drizzleProvider({
		db: drizzleSqlite(database, {
			logger: { logQuery: (sql) => sent.push(sql) },
		}),
		tables,
	});
	expect(provider.capabilities.locks).toBe(true);
	await provider.findOne(context, query);
	expect(sent.join()).not.toContain("for update");
	const asynchronous = drizzleProvider({
		db: drizzleProxy(async () => ({ rows: [] })),
		tables,
	});
	expect(asynchronous.capabilities.locks).toBe(false);
});
