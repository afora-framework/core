/**
 * The steps of docs/localized.md to turn a plain field into a localized one,
 * on a table with rows: SQL first, then the `upgrade` step and the backfill.
 */
import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	entityOf,
	blueprintOf as plain,
	repositoryOf,
	Std,
} from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle as pglite } from "drizzle-orm/pglite";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Before extends entityOf(
	plain((ctx) => ({ title: ctx.string, subtitle: ctx.optional.string })),
	{ name: "Article" },
) {}

class Article extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.localizedOf(ctx.string),
		subtitle: ctx.optionalOf(ctx.localizedOf(ctx.string)),
	})),
	{
		name: "Article",
		schemaVersion: 2,
		upgrade: {
			2: (data) => ({
				...data,
				title: { pt: data.title },
				...(typeof data.subtitle === "string" && {
					subtitle: { pt: data.subtitle },
				}),
			}),
		},
	},
) {}

const actions = ["create", "findMany"] as const;

async function convert(dialect: "sqlite" | "postgres") {
	const sqlite = new Database(":memory:");
	const postgres = dialect === "postgres" ? new PGlite() : undefined;
	const run = async (statement: string) => {
		if (postgres) await postgres.exec(statement);
		else sqlite.run(statement);
	};
	const db = postgres ? pglite(postgres) : drizzle(sqlite);
	const provider = (entity: typeof Before | typeof Article) =>
		drizzleProvider({
			db,
			tables: { Article: drizzleTableOf(entity, { dialect }) },
		});

	for (const statement of createStatementsOf(
		[drizzleTableOf(Before, { dialect })],
		dialect === "postgres" ? new PgDialect() : new SQLiteSyncDialect(),
		dialect === "postgres",
	)) {
		await run(statement);
	}
	const Old = repositoryOf({
		entity: Before,
		provider: provider(Before),
		actions,
	});
	await Old.create({ title: "Olá", subtitle: 'um "dois"' });
	await Old.create({ title: "7" });

	const Articles = repositoryOf({
		entity: Article,
		provider: provider(Article),
		actions,
	});
	const app = applicationOf({
		name: "articles",
		entities: { Article },
		repositories: { Articles },
	});
	return { app, run, Articles, close: () => postgres?.close() };
}

const SQL = {
	sqlite: [
		`ALTER TABLE "article" ADD COLUMN "schema_version" integer`,
		`UPDATE "article" SET "title" = json_quote("title")`,
		`UPDATE "article" SET "subtitle" = json_quote("subtitle") WHERE "subtitle" IS NOT NULL`,
	],
	postgres: [
		`ALTER TABLE "article" ADD COLUMN "schema_version" integer`,
		`ALTER TABLE "article" ALTER COLUMN "title" TYPE jsonb USING to_jsonb("title")`,
		`ALTER TABLE "article" ALTER COLUMN "subtitle" TYPE jsonb USING to_jsonb("subtitle")`,
	],
};

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`turning a plain field into a localized one (${dialect})`, () => {
		it("cannot be done by the backfill alone (#677)", async () => {
			const { app, run, close } = await convert(dialect);
			await run(SQL[dialect][0] as string);
			await expect(app.migrate({ mode: "apply" })).rejects.toThrow();
			await close();
		});

		it("is SQL, then the upgrade step and the backfill (#677)", async () => {
			const { app, run, Articles, close } = await convert(dialect);
			for (const statement of SQL[dialect]) await run(statement);
			// Until the backfill ends, a query by a path does not see an old row.
			const early = Articles.findMany({ where: { "title.pt": "Olá" } });
			if (dialect === "sqlite") expect(await early).toEqual([]);
			else await expect(early).rejects.toThrow();
			const report = await app.migrate({ mode: "apply" });
			expect(report.entities.Article).toMatchObject({
				scanned: 2,
				upgraded: 2,
				invalid: [],
			});
			const found = await Articles.findMany({
				orderBy: [{ key: "title.pt" }],
			});
			expect(found.map(({ title, subtitle }) => [title, subtitle])).toEqual([
				[{ pt: "7" }, undefined],
				[{ pt: "Olá" }, { pt: 'um "dois"' }],
			]);
			expect(
				await Articles.findMany({ where: { "title.pt": "Olá" } }),
			).toHaveLength(1);
			await close();
		});
	});
}
