import { Database } from "bun:sqlite";
import { describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryCursor,
	InvalidRepositoryQuery,
	repositoryOf,
} from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as pglite } from "drizzle-orm/pglite";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

/* The values a caller gives a query, through a cursor or a `where`: one its key does not hold is refused, and never reaches the database. */

setDefaultTimeout(60_000);

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		total: ctx.integer,
		price: ctx.optional.number,
		at: ctx.dateTime,
		day: ctx.date,
		done: ctx.boolean,
	})),
	{ name: "Entry" },
) {}

const databases = {
	async sqlite() {
		const client = new Database(":memory:");
		const db = sqlite(client);
		const table = drizzleTableOf(Entry, { dialect: "sqlite" });
		for (const statement of createStatementsOf(
			[table],
			(db as never as { dialect: never }).dialect,
			false,
		))
			client.run(statement);
		return drizzleProvider({ db, tables: { Entry: table } });
	},
	async postgres() {
		const client = new PGlite();
		const db = pglite(client);
		const table = drizzleTableOf(Entry, { dialect: "postgres" });
		for (const statement of createStatementsOf(
			[table],
			(db as never as { dialect: never }).dialect,
			true,
		))
			await client.exec(statement);
		return drizzleProvider({ db, tables: { Entry: table } });
	},
};

describe.each(["sqlite", "postgres"] as const)("on %s", (name) => {
	const setup = async () => {
		const Entries = repositoryOf({
			entity: Entry,
			provider: await databases[name](),
			actions: ["create", "findCursor", "findMany"],
		});
		for (const total of [1, 2, 3]) {
			await Entries.create({
				title: `t${total}`,
				total,
				price: total === 2 ? undefined : total / 2,
				at: `2027-01-0${total}T00:00:00Z`,
				day: `2027-01-0${total}`,
				done: total > 1,
			});
		}
		return Entries;
	};

	it("a cursor is read, or refused, whatever its values are", async () => {
		const Entries = await setup();
		const values = [
			...[1, 1.5, -1, 1e30, 1e308, true, null, "", "x", "a\0", "\ud800"],
			...["2027-01-01", "2027-01-01T00:00:00Z", "2016-12-31T23:59:60Z"],
			...[{ d: "2027-01-01T00:00:00Z" }, { b: "2" }, { b: "9".repeat(400) }],
		];
		for (const key of ["title", "total", "price", "at", "day", "done", "id"]) {
			const orderBy = [{ key }] as never;
			const { next } = await Entries.findCursor({ orderBy, limit: 1 });
			const payload = JSON.parse(
				Buffer.from(String(next), "base64url").toString(),
			);
			expect(
				(await Entries.findCursor({ orderBy, after: next })).items,
			).toHaveLength(2);
			for (const value of values) {
				for (let at = 0; at < payload.a.length; at++) {
					const a = payload.a.with(at, value);
					const after = Buffer.from(JSON.stringify({ ...payload, a })).toString(
						"base64url",
					);
					const error = await Entries.findCursor({ orderBy, after }).then(
						() => undefined,
						(thrown) => thrown,
					);
					expect([
						key,
						a,
						error === undefined || error instanceof InvalidRepositoryCursor,
						String(error?.message ?? ""),
					]).toEqual([key, a, true, expect.any(String)]);
				}
			}
		}
	});

	it("a NUL in a where is refused", async () => {
		const Entries = await setup();
		for (const title of ["t1\0", { in: ["t1", "\0"] }]) {
			await expect(
				Entries.findMany({ where: { title } }),
			).rejects.toBeInstanceOf(InvalidRepositoryQuery);
		}
		expect(await Entries.findMany({ where: { title: "t1" } })).toHaveLength(1);
	});
});
