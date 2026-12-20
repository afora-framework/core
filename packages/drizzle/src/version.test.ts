import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

class Page extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Page", change: ["title"], versioned: true },
) {}
const table = `CREATE TABLE pages (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer, title text NOT NULL)`;

/** The standard use cases with the version a call expects, over `provider`. */
async function check(provider: IRepositoryProvider, clear: () => unknown) {
	const Pages = repositoryOf({
		entity: Page,
		actions: ["create", "findById", "update", "delete", "restore"],
		deletion: "soft",
		provider,
	});
	const { update, delete: remove, restore } = StdUseCases.context;
	const { id } = await Pages.create(new Page({ title: "Home" }));
	const stale = (call: Promise<unknown>) =>
		expect(
			call.then(
				() => undefined,
				(error) => error,
			),
		).resolves.toBeInstanceOf(RepositoryConcurrencyConflict);
	await update(Pages).run({ id, title: "B", version: 1 });
	await stale(update(Pages).run({ id, title: "C", version: 1 }));
	await stale(remove(Pages).run({ id, version: 1 }));
	expect((await Pages.findById(id))?.title).toBe("B");
	await remove(Pages).run({ id, version: 2 });
	await stale(restore(Pages).run({ id, version: 2 }));
	expect(await Pages.findById(id)).toBeUndefined();
	const { item } = await restore(Pages).run({ id, version: 3 });
	expect([item.title, item.version]).toEqual(["B", 4]);
	// A row stored before the entity was versioned is at version 1.
	await clear();
	await stale(update(Pages).run({ id, title: "D", version: 4 }));
	expect(
		(await update(Pages).run({ id, title: "D", version: 1 })).item.version,
	).toBe(2);
}

describe("the version a change expects", () => {
	const client = new PGlite();
	// Without it the WASM runtime ends the process with a nonzero exit code.
	afterAll(() => client.close());

	it("is compared on SQLite (#371)", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(table);
		await check(
			drizzleProvider({
				db: drizzleSqlite(sqlite),
				tables: {
					Page: drizzleTableOf(Page, { dialect: "sqlite", name: "pages" }),
				},
			}),
			() => sqlite.run("UPDATE pages SET version = NULL"),
		);
	});

	it("is compared on Postgres (PGlite) (#371)", async () => {
		await client.exec(table);
		await check(
			drizzleProvider({
				db: drizzlePglite(client),
				tables: {
					Page: drizzleTableOf(Page, { dialect: "postgres", name: "pages" }),
				},
			}),
			() => client.exec("UPDATE pages SET version = NULL"),
		);
	});
});
