import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryEntityNotFound,
	Serial,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { drizzleProvider } from "./index";

const client = new PGlite();
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, rank: ctx.integer })),
	{ name: "Note", id: Serial },
) {}

/** Each kind of integer column, and numbers it cannot hold. */
const KINDS = {
	smallint: {
		id: pg.smallserial().primaryKey(),
		rank: pg.smallint(),
		beyond: [32_768, -32_769],
	},
	integer: {
		id: pg.serial().primaryKey(),
		rank: pg.integer(),
		beyond: [2 ** 31, -(2 ** 31) - 1],
	},
	"bigint as a number": {
		id: pg.bigserial({ mode: "number" }).primaryKey(),
		rank: pg.bigint({ mode: "number" }),
		beyond: [2 ** 63, 1e20, -1e30],
	},
	"bigint as a bigint": {
		id: pg.bigserial({ mode: "bigint" }).primaryKey(),
		rank: pg.bigint({ mode: "bigint" }),
		beyond: [2 ** 63, 1e20, -1e30],
	},
};

for (const [kind, { id, rank, beyond }] of Object.entries(KINDS)) {
	describe(`a number a ${kind} column cannot hold finds no row`, () => {
		const name = kind.replaceAll(" ", "_");
		const type = kind.split(" ")[0];
		const provider = drizzleProvider({
			db: drizzle(client),
			tables: {
				Note: pg.pgTable(name, {
					id,
					createdAt: pg.text(),
					updatedAt: pg.text(),
					title: pg.text(),
					rank,
				}),
			},
		});
		const context = {
			entity: Note,
			name: "NoteRepository",
			unique: ["id"],
			indexes: {},
			env: {},
		} as unknown as RepositoryContext;
		const scoped = {
			...context,
			scope: { key: "rank", value: 1 },
		} as unknown as RepositoryContext;
		const createdAt = "2026-01-01T00:00:00.000Z";
		const ready = client.exec(
			`CREATE TABLE ${name} (id ${type} PRIMARY KEY, "createdAt" text, "updatedAt" text, title text, rank ${type}); INSERT INTO ${name} VALUES (1, '${createdAt}', NULL, 'a', 1)`,
		);

		it("in the reads and in where", async () => {
			await ready;
			for (const value of beyond) {
				for (const where of [{ id: value }, { rank: value }]) {
					expect(await provider.findOne(context, { where })).toBeUndefined();
					expect(await provider.count(context, { where })).toBe(0);
				}
				const where = { rank: { in: [value, 1] } };
				expect(await provider.findMany(context, { where })).toHaveLength(1);
			}
		});

		it("in the id of a write", async () => {
			await ready;
			for (const value of beyond) {
				for (const at of [context, scoped]) {
					expect(
						await provider.patch?.(at, value, { title: "b" }),
					).toBeUndefined();
					for (const write of [
						() => provider.increment?.(at, value, { rank: 1 }),
						() =>
							provider.update(at, {
								id: value,
								createdAt,
								title: "b",
								rank: 1,
							}),
						() => provider.remove(at, value),
					])
						await expect(write()).rejects.toBeInstanceOf(
							RepositoryEntityNotFound,
						);
				}
				expect(
					await provider.patch?.(
						context,
						1,
						{ title: "b" },
						{ where: { rank: value } },
					),
				).toBeUndefined();
			}
			expect(await provider.findMany(context)).toMatchObject([{ title: "a" }]);
		});

		it("as the position a page starts after", async () => {
			await ready;
			const page = (key: string, direction: "asc" | "desc", value: number) =>
				provider.findMany(context, {
					orderBy: [{ key, direction }],
					after: [value],
				});
			for (const value of beyond)
				for (const key of ["id", "rank"]) {
					// Every row is on one side of it.
					expect(await page(key, "asc", value)).toHaveLength(value > 0 ? 0 : 1);
					expect(await page(key, "desc", value)).toHaveLength(
						value > 0 ? 1 : 0,
					);
				}
			const [value] = beyond as [number, number];
			expect(
				await provider.findMany(context, {
					orderBy: [
						{ key: "rank", direction: "asc" },
						{ key: "id", direction: "asc" },
					],
					after: [value, 0],
				}),
			).toEqual([]);
		});

		it("as the tenant of a call", async () => {
			await ready;
			for (const value of beyond) {
				const other = {
					...context,
					scope: { key: "rank", value },
				} as unknown as RepositoryContext;
				expect(
					await provider.findMany(other, { where: { rank: value } }),
				).toEqual([]);
				expect(
					await provider.patch?.(other, 1, { title: "b" }),
				).toBeUndefined();
			}
		});
	});
}
