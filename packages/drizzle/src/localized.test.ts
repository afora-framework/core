import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { blueprintBuilderOf, entityOf, repositoryOf, Std } from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { PgDialect, getTableConfig as pgConfigOf } from "drizzle-orm/pg-core";
import { SQLiteSyncDialect, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

const I18n = localizedPluginOf({ default: "pt", others: ["en", "pt-BR"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Page extends entityOf(
	blueprintOf((ctx) => ({
		kind: ctx.string,
		title: ctx.localizedOf(ctx.string),
		rank: ctx.localizedOf(ctx.integer),
	})),
	{ name: "Page" },
) {}

const indexes = {
	byTitle: { where: ["kind"], orderBy: "title.pt" },
	byBrazil: { where: ["title.pt-BR"] },
	byRank: { where: [], orderBy: "rank.pt" },
} as const;

describe("an index on one language of a localized field", () => {
	it("is an expression index in the SQLite schema, which the query uses (#677)", () => {
		const table = drizzleTableOf(Page, { dialect: "sqlite", indexes });
		const created = createStatementsOf(
			[table],
			new SQLiteSyncDialect(),
			false,
		).filter((statement) => statement.startsWith("CREATE INDEX"));
		expect(created).toEqual([
			`CREATE INDEX "page_by_title" ON "page" ("kind", json_extract("title", '$."pt"'));`,
			`CREATE INDEX "page_by_brazil" ON "page" (json_extract("title", '$."pt-BR"'));`,
			`CREATE INDEX "page_by_rank" ON "page" (json_extract("rank", '$."pt"'));`,
		]);
	});

	it("is an expression index in the Postgres schema (#677)", () => {
		const table = drizzleTableOf(Page, { dialect: "postgres", indexes });
		expect(pgConfigOf(table).indexes.length).toBe(3);
		const created = createStatementsOf([table], new PgDialect(), true).filter(
			(statement) => statement.startsWith("CREATE INDEX"),
		);
		expect(created).toEqual([
			`CREATE INDEX "page_by_title" ON "page" USING btree ("kind", ((("title" #>> '{}')::jsonb ->> 'pt') COLLATE "C") ASC NULLS FIRST, "id" COLLATE "C");`,
			`CREATE INDEX "page_by_brazil" ON "page" USING btree (((("title" #>> '{}')::jsonb ->> 'pt-BR') COLLATE "C"));`,
			`CREATE INDEX "page_by_rank" ON "page" USING btree (((("rank" #>> '{}')::jsonb ->> 'pt')::double precision) ASC NULLS FIRST, "id" COLLATE "C");`,
		]);
	});

	it("serves the reads of the repository, on a table of its own (#677)", async () => {
		const sqlite = new Database(":memory:");
		const table = drizzleTableOf(Page, { dialect: "sqlite", indexes });
		for (const statement of createStatementsOf(
			[table],
			new SQLiteSyncDialect(),
			false,
		)) {
			sqlite.run(statement);
		}
		const queries: string[] = [];
		const Pages = repositoryOf({
			entity: Page,
			provider: drizzleProvider({
				db: drizzle(sqlite, {
					logger: { logQuery: (query) => queries.push(query) },
				}),
				tables: { Page: table },
			}),
			actions: ["create", "findMany"],
			indexes,
		});
		await Pages.create({
			kind: "a",
			title: { pt: "Olá", "pt-BR": "Oi" },
			rank: { pt: 1 },
		});
		queries.length = 0;
		const found = await Pages.findMany({
			where: { kind: "a", "title.pt": { gte: "O" } },
			orderBy: [{ key: "title.pt" }],
		});
		expect(found.map((page) => page.title.pt)).toEqual(["Olá"]);
		const plan = sqlite
			.query(`EXPLAIN QUERY PLAN ${queries.at(-1)}`)
			.all("a", "O") as { detail: string }[];
		expect(plan.map(({ detail }) => detail).join()).toContain("page_by_title");
	});

	it("is refused over a column that keeps no JSON (#677)", async () => {
		const table = sqliteTable("loose", {
			id: text("id").primaryKey(),
			title: text("title"),
		});
		const provider = drizzleProvider({
			db: drizzle(new Database(":memory:")),
			tables: { Page: table },
		});
		const Pages = repositoryOf({
			entity: Page,
			provider,
			actions: ["findMany"],
		});
		await expect(
			Pages.findMany({ where: { "title.pt": "a" } }),
		).rejects.toThrow();
	});
});
