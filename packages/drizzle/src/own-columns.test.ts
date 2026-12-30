import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { blueprintOf, entityOf, InvalidRepositoryQuery } from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzleProvider, drizzleTableOf } from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note" },
) {}

it("takes no name of Object.prototype for a column", async () => {
	const db = new Database(":memory:");
	const provider = drizzleProvider({
		db: drizzle(db),
		tables: { Note: drizzleTableOf(Note, { dialect: "sqlite" }) },
		createTables: true,
		migrations: "apply",
	});
	const context = {
		entity: Note,
		name: "NoteRepository",
		unique: ["id"],
		indexes: {},
	} as unknown as RepositoryContext;
	db.run(
		'CREATE TABLE note (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)',
	);
	for (const key of ["constructor", "toString"]) {
		await expect(
			provider.findMany(context, { orderBy: [{ key }] }),
		).rejects.toThrow(InvalidRepositoryQuery);
	}
});
