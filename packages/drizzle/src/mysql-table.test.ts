import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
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
import {
	getTableConfig,
	int,
	json,
	longtext,
	MySqlDialect,
	MySqlTable,
	mysqlTable,
	varchar,
} from "drizzle-orm/mysql-core";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf, declaredIndexesOf } from "./create-table";
import {
	drizzleCatalogOf,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/*
 * The tables of MySQL and MariaDB (#681): what `drizzleTableOf` declares, which
 * needs no server, and the DDL made of it, which each server runs.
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

const ddlOf = (...tables: object[]) =>
	createStatementsOf(tables as never, new MySqlDialect() as never);

/** Names of 40 characters and more, so that what is made of them passes 64. */
const LONG = "a_very_long_name_of_a_table_of_the_spec";
const longKey = "theKeyThatHasAVeryLongNameInTheBlueprint";

class Long extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		[longKey]: ctx.string,
		title: ctx.string,
	})),
	{ name: "Long", unique: [longKey] },
) {}

const longTable = (scope?: string) =>
	mysql(Long, {
		name: LONG,
		text: ["title"],
		indexes: {
			theRowsOfOneTenantByItsTitle: { where: ["tenant", "title"] },
			theRowsOfOneTenantByItsTitleAgain: { where: ["title", "tenant"] },
		},
		...(scope === undefined ? {} : { scope }),
	});

const parents = mysqlTable(`${LONG}_parents`, {
	id: int("id").primaryKey(),
});
const children = mysqlTable(`${LONG}_children`, {
	id: int("id").primaryKey(),
	parent: int("parent_of_this_row").references(() => parents.id),
});

const HOSTILE = "it's a \\ back\\' slash \0 end\\";
const defaults = () =>
	mysqlTable("defaults", {
		id: int("id").primaryKey(),
		short: varchar("short", { length: 100 }).notNull().default(HOSTILE),
		long: longtext("long").notNull().default(HOSTILE),
		data: json("data").notNull().default({ text: HOSTILE }),
		quoted: varchar("quoted", { length: 20 }).notNull().default("it's"),
	});

const namesOf = (table: object) =>
	declaredIndexesOf(table as never, new MySqlDialect() as never).map(
		({ name }) => name,
	);

describe("the DDL of a MySQL table", () => {
	test("indexes and unique keys are inside CREATE TABLE (#681)", () => {
		const statements = ddlOf(
			mysql(Post, {
				scope: "tenant",
				indexes: { recent: { where: ["tenant"], orderBy: "at" } },
			}),
		);
		expect(statements).toHaveLength(1);
		expect(statements[0]).toStartWith("CREATE TABLE `post` (");
		expect(statements[0]).toContain("KEY `post_recent` (`tenant`, `at`)");
		expect(statements[0]).toContain(
			"UNIQUE KEY `post_tenant_slug_unique` (`tenant`, `slug`)",
		);
		expect(ddlOf(mysql(Post))[0]).toContain(
			"UNIQUE KEY `post_slug_unique` (`slug`)",
		);
	});

	test("a long name is cut with a digest (#681)", () => {
		for (const table of [longTable(), longTable("tenant")]) {
			const names = [
				...namesOf(table),
				...Object.values(getTableColumns(table as MySqlTable)).map(
					({ name }) => name,
				),
			];
			for (const name of names)
				expect([...name].length).toBeLessThanOrEqual(64);
			expect(new Set(namesOf(table)).size).toBe(namesOf(table).length);
			expect(names.some((name) => /_[0-9a-f]{8}$/.test(name))).toBe(true);
			for (const name of namesOf(table))
				expect(ddlOf(table)[0]).toContain(`\`${name}\``);
		}
		const [, , key] = ddlOf(parents, children);
		const label = /ADD CONSTRAINT `([^`]+)` FOREIGN KEY/.exec(
			key as string,
		)?.[1];
		expect(label).toHaveLength(64);
		expect(label).toMatch(/_[0-9a-f]{8}$/);
	});

	test("a default with a quote or a backslash stays a literal (#681)", () => {
		const [statement] = ddlOf(defaults());
		expect(statement).toContain("DEFAULT 'it''s'");
		// By its bytes, so that no `sql_mode` changes what the file means.
		expect(statement).toContain("DEFAULT (convert(X'");
		expect(statement).not.toContain("back");
	});

	test("the pending index is on a generated column (#681)", () => {
		const table = mysql(Long, { name: "note", text: ["title"] });
		const [statement] = ddlOf(table);
		expect(statement).toContain(
			"`title_folded_pending` tinyint GENERATED ALWAYS AS (case when `title_folded` is null and `title` is not null then 1 end) VIRTUAL",
		);
		expect(statement).toContain(
			"KEY `note_title_folded_pending` (`title_folded_pending`)",
		);
		expect(statement).not.toContain("WHERE");
	});
});

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`the DDL on ${server}`, () => {
		let database: ScratchDatabase;
		beforeAll(async () => {
			database = await scratchDatabase(url as string, "table");
		});
		afterAll(async () => {
			await database?.drop();
		});

		const run = async (text: string, values?: unknown[]) =>
			(await database.pool.query(text, values))[0] as Record<string, unknown>[];
		const create = async (...tables: object[]) => {
			for (const statement of ddlOf(...tables)) await run(statement);
		};
		const indexNames = async (table: string) =>
			new Set(
				(await run(`show index from \`${table}\``)).map((row) => row.Key_name),
			);

		test("creates every kind of column, index and unique key (#681)", async () => {
			const table = mysql(Post, {
				scope: "tenant",
				text: ["title", "slug"],
				indexes: {
					recent: { where: ["tenant"], orderBy: "at" },
					byTitle: { where: ["tenant"], startsWith: "slug" },
				},
			});
			await create(table);
			expect(await indexNames("post")).toEqual(
				new Set(["PRIMARY", ...namesOf(table)]),
			);
			// MariaDB would take an index too long for it as a hash one, or a prefix.
			const parts = await run("show index from post");
			for (const part of parts)
				expect([part.Index_type, part.Sub_part]).toEqual(["BTREE", null]);
		});

		test("takes a serial id and long names (#681)", async () => {
			class Counted extends entityOf(
				blueprintOf((ctx) => ({ n: ctx.integer })),
				{ name: "Counted", id: Serial },
			) {}
			await create(mysql(Counted));
			await run("insert into counted (n, `createdAt`) values (1, now())");
			expect((await run("select id from counted"))[0]?.id).toBe(1);
			await create(longTable("tenant"));
			expect(await indexNames(LONG)).toEqual(
				new Set(["PRIMARY", ...namesOf(longTable("tenant"))]),
			);
			await create(parents, children);
			await create(drizzleSequencesTable("mysql"));
		});

		test("keeps a default as it is written (#681)", async () => {
			const table = defaults();
			await create(table);
			await run("insert into defaults (id) values (1)");
			const [row] = await run(
				"select short, `long`, cast(data as char) as data, quoted from defaults",
			);
			expect(row?.short).toBe(HOSTILE);
			expect(row?.long).toBe(HOSTILE);
			expect(JSON.parse(row?.data as string)).toEqual({ text: HOSTILE });
			expect(row?.quoted).toBe("it's");
		});

		test("looks for the pending rows by the index (#681)", async () => {
			await create(mysql(Long, { name: "note", text: ["title"] }));
			const insert = (id: string, folded: string | null) =>
				run(
					`insert into note (id, \`createdAt\`, tenant, \`${longKey}\`, title, title_folded) values (?, now(), 't', ?, 'A', ?)`,
					[id, id, folded],
				);
			for (let index = 0; index < 200; index++) await insert(`${index}`, "a");
			await insert("pending", null);
			await run("analyze table note");
			const query = "select id from note where title_folded_pending = 1";
			expect(await run(query)).toEqual([{ id: "pending" }]);
			expect((await run(`explain ${query}`))[0]?.key).toBe(
				"note_title_folded_pending",
			);
		});
	});
}
