import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import {
	blueprintBuilderOf,
	entityOf,
	InvalidRepositoryCursor,
	InvalidRepositoryQuery,
	Std,
} from "@afora/core";
import type {
	IRepositoryProvider,
	ProviderQuery,
	RepositoryContext,
} from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { getTableColumns } from "drizzle-orm";
import {
	datetime,
	MySqlDialect,
	type MySqlTable,
	mysqlTable,
	varchar,
} from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* `where`, cursors, groups and text over MySQL and MariaDB (#681). */

const I18n = localizedPluginOf({ default: "pt", others: ["en"] });

class Note extends entityOf(
	blueprintBuilderOf(
		Std,
		I18n,
	)((ctx) => ({
		name: ctx.optionalOf(ctx.string),
		body: ctx.optionalOf(ctx.string),
		n: ctx.optionalOf(ctx.integer),
		at: ctx.optionalOf(ctx.dateTime),
		title: ctx.optionalOf(ctx.localizedOf(ctx.string)),
		label: ctx.optionalOf(ctx.localizedOf(ctx.email)),
	})),
	{ name: "Note" },
) {}

const context = {
	entity: Note,
	name: "Note",
	unique: ["id"],
	env: {},
} as unknown as RepositoryContext;

const LONG_VALUE = "v".repeat(300);

class Ticket extends entityOf(
	blueprintBuilderOf(Std)((ctx) => ({
		status: ctx.enumOf(["open", "closed"]),
		kind: ctx.optionalOf(ctx.enumOf(["a", LONG_VALUE])),
	})),
	{ name: "Ticket" },
) {}

const ticketContext = {
	entity: Ticket,
	name: "Ticket",
	unique: ["id"],
	env: {},
} as unknown as RepositoryContext;

/** A hand-written table whose `name` compares without regard to case. */
const loose = mysqlTable("loose_note", {
	id: varchar("id", { length: 255 }).primaryKey(),
	name: varchar("name", { length: 100 }),
});

const walk = async (
	provider: IRepositoryProvider,
	at: RepositoryContext,
	orderBy: NonNullable<ProviderQuery["orderBy"]>,
): Promise<unknown[]> => {
	const seen: unknown[] = [];
	let after: unknown[] | undefined;
	for (let pages = 0; pages < 100; pages++) {
		const rows = await provider.findMany(at, {
			orderBy,
			limit: 2,
			...(after === undefined ? {} : { after }),
		} as ProviderQuery);
		if (rows.length === 0) return seen;
		seen.push(...rows.map((row) => row.id));
		const last = rows.at(-1) as Record<string, unknown>;
		after = orderBy.map(({ key }) =>
			key
				.split(".")
				.reduce<unknown>((value, part) => (value as never)?.[part], last),
		);
	}
	throw new Error("the cursor does not end");
};

const reasonOf = async (work: Promise<unknown>): Promise<string> => {
	const error = await work.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return (error as { details: { reason: string } }).details.reason;
};

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`queries on ${server}`, () => {
		const mariadb = server === "MariaDB";
		let scratch: ScratchDatabase;
		const table = drizzleTableOf(Note, {
			dialect: "mysql",
			text: ["name"],
			indexes: { byName: { where: ["n"], orderBy: "name" } },
		});
		const provider = () =>
			drizzleProvider({ db: drizzle(scratch.pool), tables: { Note: table } });

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "query");
			for (const statement of createStatementsOf(
				[table],
				new MySqlDialect() as never,
			))
				await scratch.pool.query(statement);
			await scratch.pool.query(
				"create table dated (id varchar(255) collate utf8mb4_0900_bin primary key, name datetime(3))",
			);
			await scratch.pool.query(
				"create table loose_note (id varchar(255) collate utf8mb4_0900_bin primary key, name varchar(100) collate utf8mb4_general_ci)",
			);
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		const seeded = async (...rows: Record<string, unknown>[]) => {
			await scratch.pool.query("delete from note");
			const store = provider();
			for (const [index, row] of rows.entries())
				await store.insert(context, {
					id: `${index + 1}`,
					createdAt: "2026-01-01T00:00:00.000Z",
					...row,
				});
			return store;
		};
		const ids = (rows: readonly Record<string, unknown>[]) =>
			rows.map((row) => row.id).sort();

		it("an enumOf key is a varchar(255), ordered and grouped by (#681)", async () => {
			const tickets = drizzleTableOf(Ticket, { dialect: "mysql" });
			const columns = getTableColumns(tickets as MySqlTable);
			expect(columns.status?.getSQLType()).toStartWith("varchar(255) ");
			expect(columns.kind?.getSQLType()).toStartWith("varchar(300) ");
			await scratch.pool.query("drop table if exists ticket");
			for (const statement of createStatementsOf(
				[tickets],
				new MySqlDialect() as never,
			))
				await scratch.pool.query(statement);
			const store = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Ticket: tickets },
			});
			for (const [id, status] of [
				["1", "open"],
				["2", "closed"],
				["3", "open"],
			])
				await store.insert(ticketContext, {
					id,
					createdAt: "2026-01-01T00:00:00.000Z",
					status,
				});
			const sorted = await store.findMany(ticketContext, {
				orderBy: [{ key: "status" }, { key: "id" }],
			} as never);
			expect(sorted.map((row) => row.id)).toEqual(["2", "1", "3"]);
			const firsts = await store.findMany(ticketContext, {
				group: { key: "status", limit: 1 },
			} as never);
			expect(ids(firsts)).toHaveLength(2);
			const counts = await store.findMany(ticketContext, {
				group: { key: "status", count: true },
			} as never);
			expect(counts).toHaveLength(2);
		});

		it("a string id of another kind matches no row (#681)", async () => {
			const store = await seeded({ name: "1abc", n: 1 });
			await scratch.pool.query(
				"insert into note (id, createdAt) values ('1abc', '2026-01-01')",
			);
			for (const where of [
				{ id: 1 },
				{ id: true },
				{ name: 1 },
				{ n: "1abc" },
				{ n: "1" },
				{ n: { in: ["1abc"] } },
				{ at: "not a date" },
			])
				expect(await store.findMany(context, { where } as never)).toEqual([]);
			for (const [orderBy, after] of [
				[
					[{ key: "n" }, { key: "id" }],
					["1abc", "1"],
				],
				[[{ key: "id" }], [1]],
				[
					[{ key: "at" }, { key: "id" }],
					["not a date", "1"],
				],
			] as const)
				await expect(
					store.findMany(context, { orderBy, after } as never),
				).rejects.toBeInstanceOf(InvalidRepositoryCursor);
		});

		it("an object in where binds nothing (#681)", async () => {
			const store = await seeded({ name: "a", n: 1 });
			const hostile = { "1` = 1 or `1": 1 };
			for (const where of [
				{ name: { in: [hostile, ["a"]] } },
				{ n: { in: [hostile, [1]] } },
				{ id: { in: [hostile] } },
			])
				expect(await store.findMany(context, { where } as never)).toEqual([]);
			expect(await store.count(context)).toBe(1);
		});

		it("a date range compares as dates (#681)", async () => {
			const store = await seeded(
				{ at: "2026-01-01T09:00:00.000Z" },
				{ at: "2026-01-01T11:00:00.000Z" },
				{ at: "2025-12-31T23:00:00.000Z" },
				{},
			);
			const find = (at: unknown) =>
				store.findMany(context, { where: { at } } as never).then(ids);
			// 10:00 UTC, which as a text would come after both of that day.
			expect(await find({ gte: "2026-01-01T12:00:00+02:00" })).toEqual(["2"]);
			expect(await find({ lt: "2026-01-01T00:00:00.000Z" })).toEqual(["3"]);
			expect(await find("2026-01-01T11:00:00+02:00")).toEqual(["1"]);
			for (const at of [
				{ startsWith: "2026", exact: true },
				{ contains: "2026", exact: true },
			])
				await expect(find(at)).rejects.toBeInstanceOf(InvalidRepositoryQuery);
		});

		it("a text key held in a datetime column is not searched as text (#681)", async () => {
			const stored = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: {
					Note: mysqlTable("dated", {
						id: varchar("id", { length: 255 }).primaryKey(),
						name: datetime("name", { fsp: 3 }),
					}),
				},
			});
			for (const exact of [true, false])
				for (const name of [
					{ startsWith: "2026", exact },
					{ contains: "2026", exact },
				])
					expect(
						await reasonOf(
							stored.findMany(context, { where: { name } } as never),
						),
					).toContain("date and time");
		});

		it("%, _ and backslash in a searched text are themselves (#681)", async () => {
			const names = ["50% off", "50x off", "a_b", "axb", "c\\d", "cd", "o'e"];
			const store = await seeded(...names.map((name) => ({ name })));
			const find = async (name: object) =>
				(await store.findMany(context, { where: { name } } as never))
					.map((row) => row.name)
					.sort();
			for (const exact of [true, false]) {
				for (const match of ["contains", "startsWith"]) {
					expect(await find({ [match]: "50%", exact })).toEqual(["50% off"]);
					expect(await find({ [match]: "a_", exact })).toEqual(["a_b"]);
					expect(await find({ [match]: "c\\", exact })).toEqual(["c\\d"]);
					expect(await find({ [match]: "o'", exact })).toEqual(["o'e"]);
				}
				expect(await find({ contains: "%", exact })).toEqual(["50% off"]);
				expect(await find({ contains: "\\", exact })).toEqual(["c\\d"]);
			}
		});

		it("cursor pages skip nothing with nulls and ties (#681)", async () => {
			const names = ["ana", "Ana", "ana ", "ána", "Bia", undefined];
			const rows = names.flatMap((name) =>
				[1, 1, 2, undefined].map((n) => ({ name, n })),
			);
			const store = await seeded(...rows);
			for (const direction of ["asc", "desc"] as const) {
				for (const keys of [
					["name", "n"],
					["n", "name"],
				]) {
					const orderBy = [
						...keys.map((key) => ({ key, direction })),
						{ key: "id" },
					];
					const all = await store.findMany(context, { orderBy } as never);
					const walked = await walk(store, context, orderBy);
					expect(walked).toEqual(all.map((row) => row.id));
					expect(new Set(walked).size).toBe(rows.length);
				}
			}
		});

		it("a column that ignores case is paged and grouped byte by byte (#681)", async () => {
			const at = { ...context, name: "Loose" } as RepositoryContext;
			const store = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Loose: loose },
			});
			await scratch.pool.query("delete from loose_note");
			for (const [index, name] of ["ana", "Ana", "ANA", "ana"].entries())
				await store.insert(at, { id: `${index}`, name });
			const orderBy = [{ key: "name" }, { key: "id" }];
			const all = await store.findMany(at, { orderBy } as never);
			expect(all.map((row) => row.name)).toEqual(["ANA", "Ana", "ana", "ana"]);
			expect(await walk(store, at, orderBy)).toEqual(all.map((row) => row.id));
			const counted = await store.findMany(at, {
				group: { key: "name", count: true },
			} as never);
			expect(counted.map(({ group, count }) => [group, count]).sort()).toEqual([
				["ANA", 1],
				["Ana", 1],
				["ana", 2],
			]);
			const first = await store.findMany(at, {
				group: { key: "name", limit: 1 },
				orderBy: [{ key: "id" }],
			} as never);
			expect(ids(first)).toEqual(["0", "1", "2"]);
		});

		it("a longtext orderBy is refused where it cannot be given (#681)", async () => {
			const shared = "é".repeat(700);
			const store = await seeded(
				{ body: `${shared}c`, title: { pt: "x", en: `${shared}c` } },
				{ body: `${shared}a`, title: { pt: "x", en: `${shared}a` } },
				{ body: `${shared}b`, title: { pt: "x", en: `${shared}b` } },
			);
			const asked = [
				() => store.findMany(context, { orderBy: [{ key: "body" }] } as never),
				() =>
					store.findMany(context, {
						orderBy: [{ key: "body" }, { key: "id" }],
						after: [`${shared}a`, "2"],
					} as never),
				() =>
					store.findMany(context, {
						group: { key: "body", limit: 1 },
					} as never),
				() =>
					store.findMany(context, {
						group: { key: "body", count: true },
					} as never),
				() =>
					store.findMany(context, { orderBy: [{ key: "title.en" }] } as never),
			];
			if (mariadb) {
				for (const ask of asked)
					expect(await reasonOf(ask())).toContain("256 characters");
				return;
			}
			for (const key of ["body", "title.en"]) {
				const sorted = await store.findMany(context, {
					orderBy: [{ key }, { key: "id" }],
					limit: 2,
				} as never);
				expect(sorted.map((row) => row.id)).toEqual(["2", "3"]);
			}
			for (const ask of asked) await ask();
		});

		it("one language of a text over 512 characters is compared whole (#681)", async () => {
			const long = "a".repeat(600);
			const store = await seeded(
				{
					title: { pt: "x", en: `${long}1` },
					label: { pt: "x@a.co", en: "b@a.co" },
				},
				{
					title: { pt: "x", en: `${long}2` },
					label: { pt: "x@a.co", en: "a@a.co" },
				},
				{ title: { pt: "x" } },
			);
			const find = (where: object) =>
				store.findMany(context, { where } as never).then(ids);
			expect(await find({ "title.en": `${long}1` })).toEqual(["1"]);
			expect(await find({ "title.en": { gt: `${long}1` } })).toEqual(["2"]);
			const orderBy = [{ key: "label.en" }, { key: "id" }];
			expect(await walk(store, context, orderBy)).toEqual(["3", "2", "1"]);
		});
	});
}
