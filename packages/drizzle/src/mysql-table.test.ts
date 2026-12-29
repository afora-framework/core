import { describe, expect, test } from "bun:test";
import {
	blueprintBuilderOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	Serial,
	Std,
	sequenceOf,
} from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { type Column, getTableColumns, is } from "drizzle-orm";
import { getTableConfig, MySqlTable, varchar } from "drizzle-orm/mysql-core";
import {
	drizzleCatalogOf,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

/*
 * The tables of MySQL and MariaDB (#681): what `drizzleTableOf` declares, which
 * needs no server.
 */

const BINARY = "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";

/** The type of a column, the collation of every text left out. */
const typeOf = (column: Column) =>
	column.getSQLType().replace(` ${BINARY}`, " bin");

/** What the DDL reads of the columns of `table`. */
const columnsOf = (table: object) =>
	Object.fromEntries(
		Object.values(getTableColumns(table as MySqlTable)).map((column) => [
			column.name,
			[
				typeOf(column),
				column.primary ? "primary" : "",
				column.notNull ? "not null" : "",
				column.isUnique ? "unique" : "",
			]
				.filter(Boolean)
				.join(", "),
		]),
	);

/** The columns of each index of `table`, by name. */
const indexesOf = (table: object) =>
	Object.fromEntries(
		getTableConfig(table as MySqlTable).indexes.map(({ config }) => [
			config.name,
			config.columns.map((column) => (column as Column).name),
		]),
	);

const reasonOf = (work: () => unknown): string => {
	try {
		work();
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
		return (error as { details: { reason: string } }).details.reason;
	}
	throw new Error("nothing was thrown");
};

const mysql = (
	entity: object,
	options: Omit<Parameters<typeof drizzleTableOf>[1], "dialect"> = {},
) => drizzleTableOf(entity, { ...options, dialect: "mysql" });

class Author extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		name: "Author",
	},
) {}

class Post extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		slug: ctx.string,
		title: ctx.string({ max: 80 }),
		summary: ctx.string({ max: 300 }),
		body: ctx.string,
		code: ctx.string({ max: 700 }),
		huge: ctx.string({ max: 5000 }),
		day: ctx.date,
		at: ctx.dateTime,
		views: ctx.integer,
		rating: ctx.number,
		draft: ctx.boolean,
		tags: ctx.listOf(ctx.string),
		author: Author,
		number: sequenceOf(),
	})),
	{ name: "Post", unique: ["slug"] },
) {}

describe("drizzleTableOf for MySQL", () => {
	test("derives binary varchar and longtext (#681)", () => {
		const table = mysql(Post, {
			scope: "tenant",
			indexes: { byCode: { where: ["code"] } },
		});
		expect(is(table, MySqlTable)).toBe(true);
		expect(columnsOf(table)).toEqual({
			id: "varchar(255) bin, primary, not null",
			createdAt: "datetime(3), not null",
			updatedAt: "datetime(3)",
			deletedAt: "datetime(3)",
			tenant: "varchar(255) bin, not null",
			slug: "varchar(255) bin, not null",
			title: "varchar(80) bin, not null",
			summary: "longtext bin, not null",
			body: "longtext bin, not null",
			code: "varchar(700) bin, not null",
			huge: "longtext bin, not null",
			day: "varchar(10) bin, not null",
			at: "datetime(3), not null",
			views: "bigint, not null",
			rating: "double, not null",
			draft: "boolean, not null",
			tags: "json, not null",
			author: "varchar(255) bin, not null",
			number: "bigint",
		});
		expect(
			columnsOf(
				mysql(Post, { indexes: { a: { where: ["huge", "summary"] } } }),
			),
		).toMatchObject({
			// Listed and longer than 768: 255. Listed and longer than 255: as declared.
			huge: "varchar(255) bin, not null",
			summary: "varchar(300) bin, not null",
			slug: "varchar(255) bin, not null, unique",
		});
	});

	test("date-time is datetime(3), in UTC (#681)", () => {
		const { at, createdAt } = getTableColumns(mysql(Post) as MySqlTable);
		for (const column of [at, createdAt] as Column[]) {
			expect(column.columnType).toBe("MySqlDateTime");
			expect(
				column.mapToDriverValue(new Date("2026-03-29T03:30:00.007+02:00")),
			).toBe("2026-03-29 01:30:00.007");
			expect(
				(
					column.mapFromDriverValue("1969-12-31 23:59:59.999") as Date
				).toISOString(),
			).toBe("1969-12-31T23:59:59.999Z");
		}
	});

	test("an index does not append the id (#681)", () => {
		const table = mysql(Post, {
			indexes: { recent: { where: ["tenant"], orderBy: "at" } },
		});
		expect(indexesOf(table)).toEqual({ post_recent: ["tenant", "at"] });
	});

	test("a serial id counts by itself (#681)", () => {
		class Counted extends entityOf(
			blueprintOf((ctx) => ({ n: ctx.integer })),
			{
				name: "Counted",
				id: Serial,
			},
		) {}
		const { id } = getTableColumns(mysql(Counted) as MySqlTable);
		expect([id?.getSQLType(), id?.primary]).toEqual(["bigint", true]);
		expect((id as { autoIncrement?: boolean }).autoIncrement).toBe(true);
	});

	test("the folded text of a startsWith key fits its index (#681)", () => {
		const table = mysql(Post, {
			text: ["title", "slug", "body"],
			indexes: { byTitle: { where: ["tenant"], startsWith: "slug" } },
		});
		expect(columnsOf(table)).toMatchObject({
			slug: "varchar(255) bin, not null, unique",
			slug_folded: "varchar(510) bin",
			title_folded: "longtext bin",
			body_folded: "longtext bin",
		});
		class Wide extends entityOf(
			blueprintOf((ctx) => ({ a: ctx.string, b: ctx.string({ max: 600 }) })),
			{ name: "Wide" },
		) {}
		// 768 characters are 3072 bytes, and `a` takes 1020 of them.
		expect(
			columnsOf(
				mysql(Wide, {
					text: ["b"],
					indexes: { x: { where: ["a"], startsWith: "b" } },
				}),
			),
		).toMatchObject({ b_folded: "varchar(513) bin" });
	});

	test("a wide key of an index takes what the others leave of 3072 bytes (#681)", () => {
		class Scoped extends entityOf(
			blueprintOf((ctx) => ({
				tenant: ctx.string,
				key: ctx.string({ max: 768 }),
			})),
			{ name: "Scoped", unique: ["key"] },
		) {}
		expect(columnsOf(mysql(Scoped))).toMatchObject({
			key: "varchar(768) bin, not null, unique",
		});
		expect(columnsOf(mysql(Scoped, { scope: "tenant" }))).toMatchObject({
			tenant: "varchar(255) bin, not null",
			key: "varchar(513) bin, not null",
		});
	});

	test("refuses search, a localized index and an index over 3072 bytes (#681)", () => {
		expect(
			reasonOf(() =>
				mysql(Post, { indexes: { q: { where: [], search: ["body"] } } }),
			),
		).toContain("search");

		const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
		class Page extends entityOf(
			blueprintBuilderOf(
				Std,
				I18n,
			)((ctx) => ({
				title: ctx.localizedOf(ctx.string),
			})),
			{ name: "Page" },
		) {}
		expect(
			reasonOf(() => mysql(Page, { indexes: { t: { where: ["title.en"] } } })),
		).toContain("localized");

		expect(
			reasonOf(() =>
				mysql(Post, {
					indexes: {
						all: { where: ["tenant", "slug", "body"], orderBy: "author" },
					},
				}),
			),
		).toContain("3072 bytes");
		expect(
			reasonOf(() => mysql(Post, { indexes: { t: { where: ["tags"] } } })),
		).toContain("JSON");
	});

	test("an override is taken as it is (#681)", () => {
		const table = mysql(Post, {
			overrides: { body: varchar("text_of_body", { length: 20 }) },
		});
		expect(columnsOf(table)).toMatchObject({ text_of_body: "varchar(20)" });
	});

	test("drizzleSequencesTable takes mysql (#681)", () => {
		expect(columnsOf(drizzleSequencesTable("mysql"))).toEqual({
			counter: "varchar(768) bin, primary, not null",
			value: "bigint, not null",
		});
	});

	test("drizzleCatalogOf takes mysql (#681)", () => {
		expect(
			drizzleCatalogOf({ dialect: ["mysql", "sqlite"] })[0].tables.dialect,
		).toEqual(["mysql", "sqlite"]);
		expect(
			reasonOf(() => drizzleCatalogOf({ dialect: "mariadb" as never })),
		).toContain('"sqlite", "postgres", "mysql"');
		expect(
			reasonOf(() => drizzleTableOf(Post, { dialect: "mariadb" as never })),
		).toContain('"sqlite", "postgres" or "mysql"');
	});
});

describe("the DDL-relevant types of a MySQL table", () => {
	test("a table with every kind of column (#681)", () => {
		const table = mysql(Post, {
			scope: "tenant",
			indexes: {
				recent: { where: ["tenant"], orderBy: "at" },
			},
		});
		expect({
			columns: Object.fromEntries(
				Object.values(getTableColumns(table as MySqlTable)).map((column) => [
					column.name,
					column.getSQLType(),
				]),
			),
			indexes: indexesOf(table),
		}).toMatchSnapshot();
	});
});
