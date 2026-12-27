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
	async sqlite(entity: typeof Entry = Entry) {
		const client = new Database(":memory:");
		const db = sqlite(client);
		const table = drizzleTableOf(entity, { dialect: "sqlite" });
		for (const statement of createStatementsOf(
			[table],
			(db as never as { dialect: never }).dialect,
			false,
		))
			client.run(statement);
		return drizzleProvider({
			db,
			tables: { [entity === Entry ? "Entry" : "Task"]: table },
		});
	},
	async postgres(entity: typeof Entry = Entry) {
		const client = new PGlite();
		const db = pglite(client);
		const table = drizzleTableOf(entity, { dialect: "postgres" });
		for (const statement of createStatementsOf(
			[table],
			(db as never as { dialect: never }).dialect,
			true,
		))
			await client.exec(statement);
		return drizzleProvider({
			db,
			tables: { [entity === Entry ? "Entry" : "Task"]: table },
		});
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

	it("a cursor of rows that are not migrated goes on, by a page or a walk", async () => {
		class Task extends entityOf(
			blueprintOf((ctx) => ({
				state: ctx.enumOf(["open", "done"]),
				due: ctx.dateTime,
				total: ctx.integer,
			})),
			{
				name: "Task",
				schemaVersion: 2,
				upgrade: {
					2: (data) => ({
						...data,
						state: "open",
						due: `${data.due}T00:00:00Z`,
					}),
				},
			},
		) {}
		const provider = await databases[name](Task as never);
		const Tasks = repositoryOf({
			entity: Task,
			provider,
			actions: ["findCursor", "forEachPage"],
		});
		for (const n of [1, 2, 3]) {
			await provider.insert(
				{ entity: Task, name: "Tasks", unique: ["id"], env: {} } as never,
				{
					id: `0190a6a0-0000-7000-8000-00000000000${n}`,
					createdAt: "2026-01-01T00:00:00.000Z",
					state: "draft",
					due: `2026-01-0${n}`,
					total: n,
				},
			);
		}
		for (const key of ["state", "due"] as const) {
			const query = { orderBy: [{ key }], limit: 1 } as never;
			const first = await Tasks.findCursor(query);
			const second = await Tasks.findCursor({
				...(query as object),
				after: first.next,
			} as never);
			expect(second.items).toHaveLength(1);
			expect(await Tasks.forEachPage(query, () => {})).toEqual({
				done: true,
				pages: 3,
				items: 3,
			});
		}
		// The type of the key says nothing here: what the database refuses does.
		for (const value of ["x", true, 1.5, "a\0", { b: "9".repeat(400) }]) {
			const a = [value, "x"];
			const payload = JSON.stringify({ v: 1, k: ["total:asc", "id:asc"], a });
			const error = await Tasks.findCursor({
				orderBy: [{ key: "total" }],
				after: Buffer.from(payload).toString("base64url"),
			}).then(
				() => undefined,
				(thrown) => thrown,
			);
			expect([
				value,
				error === undefined || error instanceof InvalidRepositoryCursor,
				String(error?.message ?? ""),
			]).toEqual([value, true, expect.any(String)]);
		}
	});

	it("a next made from a text with a NUL is taken", async () => {
		// Postgres stores no such text.
		if (name === "postgres") return;
		const Entries = await setup();
		await Entries.create({
			title: "a\0b",
			total: 4,
			at: "2027-01-04T00:00:00Z",
			day: "2027-01-04",
			done: true,
		});
		const orderBy = [{ key: "title" }] as never;
		const { next } = await Entries.findCursor({ orderBy, limit: 1 });
		const rest = await Entries.findCursor({ orderBy, after: next });
		expect(rest.items).toHaveLength(3);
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
