import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	entityOf,
	repositoryOf,
	Std,
} from "@afora/core";
import { aesGcmCipher, localizedPluginOf } from "@afora/core/experimental";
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

describe("app.migrate and an index on one language", () => {
	it("leaves a table that exists as it is, as with any index (#677)", async () => {
		const sqlite = new Database(":memory:");
		const appOf = (given: typeof indexes | Record<never, never>) => {
			const table = drizzleTableOf(Page, {
				dialect: "sqlite",
				indexes: given,
			});
			return applicationOf({
				name: "pages",
				entities: { Page },
				repositories: {
					Pages: repositoryOf({
						entity: Page,
						provider: drizzleProvider({
							db: drizzle(sqlite),
							tables: { Page: table },
							migrations: "apply",
							createTables: true,
						}),
						actions: ["create", "findMany"],
						indexes: given,
					}),
				},
			});
		};
		const found = () =>
			sqlite
				.query(
					"select name from sqlite_master where type = 'index' and name like 'page_by%'",
				)
				.all()
				.map((row) => (row as { name: string }).name);
		await appOf({}).migrate({ mode: "apply" });
		expect(found()).toEqual([]);
		// A migration of the application adds it: drizzle-kit writes the SQL
		// `createStatementsOf` gives above.
		await appOf(indexes).migrate({ mode: "apply" });
		expect(found()).toEqual([]);
		const table = drizzleTableOf(Page, { dialect: "sqlite", indexes });
		for (const statement of createStatementsOf(
			[table],
			new SQLiteSyncDialect(),
			false,
		).filter((each) => each.startsWith("CREATE INDEX"))) {
			sqlite.run(statement);
		}
		expect(found()).toHaveLength(3);
	});
});

describe("an encrypted localized field", () => {
	it("is stored as one encrypted text and read in every language (#677)", async () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ body: ctx.localizedOf(ctx.text) })),
			{ name: "Note", encrypted: ["body"] },
		) {}
		const table = drizzleTableOf(Note, { dialect: "sqlite" });
		const sqlite = new Database(":memory:");
		for (const statement of createStatementsOf(
			[table],
			new SQLiteSyncDialect(),
			false,
		)) {
			sqlite.run(statement);
		}
		const app = applicationOf({
			name: "notes",
			provider: drizzleProvider({
				db: drizzle(sqlite),
				tables: { Note: table },
			}),
			entities: { Note },
			repositories: {
				Notes: repositoryOf({
					entity: Note,
					actions: ["create", "findById", "findMany"],
				}),
			},
			runtime: {
				cipher: aesGcmCipher({
					keys: {
						a: Buffer.from(new Uint8Array(32).fill(1)).toString("base64"),
					},
					current: "a",
				}),
			},
		});
		const { Notes } = app.repositories;
		const made = await Notes.create(
			new Note({ body: { pt: "segredo", en: "secret" } }),
		);
		const stored = JSON.stringify(sqlite.query("select * from note").get());
		expect(stored).toContain("afora:enc:1:a:");
		expect(stored).not.toContain("segredo");
		expect((await Notes.findById(made.id))?.body).toEqual({
			pt: "segredo",
			en: "secret",
		});
		await expect(
			Notes.findMany({ where: { "body.pt": "segredo" } as never }),
		).rejects.toThrow("body");
	});
});
