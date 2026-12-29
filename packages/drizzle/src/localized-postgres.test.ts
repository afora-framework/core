import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { blueprintBuilderOf, entityOf, repositoryOf, Std } from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { PgDialect } from "drizzle-orm/pg-core";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * Bun SQL stores a JSON value as a JSON string that holds the JSON, which only
 * a server shows: these cases run when `AFORA_POSTGRES_URL` names one, in a
 * schema of their own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_localized_test_${process.pid}`;

const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Page extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.localizedOf(ctx.string),
		rank: ctx.optionalOf(ctx.localizedOf(ctx.integer)),
	})),
	{ name: "Page" },
) {}

const indexes = { byTitle: { where: [], orderBy: "title.pt" } } as const;

describe.skipIf(url === undefined)("localized queries on a server", () => {
	let client: SQL;
	const table = drizzleTableOf(Page, { dialect: "postgres", indexes });
	const pages = () =>
		repositoryOf({
			entity: Page,
			provider: drizzleProvider({
				db: drizzle({ client }),
				tables: { Page: table },
			}),
			actions: ["create", "findMany", "findCursor"],
			indexes,
		});

	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 1, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		for (const statement of createStatementsOf(
			[table],
			new PgDialect(),
			true,
		)) {
			await client.unsafe(statement);
		}
	});

	afterAll(async () => {
		await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client.close();
	});

	it("filters, orders and pages by one language over Bun SQL (#677)", async () => {
		const Pages = pages();
		await Pages.create({
			title: { pt: 'b "quoted" o\'one' },
			rank: { pt: 10 },
		});
		await Pages.create({ title: { pt: "B", en: "b" }, rank: { pt: 9 } });
		await Pages.create({ title: { pt: "a" } });
		const titles = async (
			query: Parameters<typeof Pages.findCursor>[0],
		): Promise<string[]> =>
			(await Pages.findCursor(query)).items.map((page) => page.title.pt);
		// By code point, not by the collation of the database.
		expect(await titles({ orderBy: [{ key: "title.pt" }] })).toEqual([
			"B",
			"a",
			'b "quoted" o\'one',
		]);
		expect(
			await titles({ where: { "title.pt": 'b "quoted" o\'one' } }),
		).toEqual(['b "quoted" o\'one']);
		expect(await titles({ where: { "rank.pt": { gt: 9 } } })).toEqual([
			'b "quoted" o\'one',
		]);
		expect(await titles({ orderBy: [{ key: "rank.pt" }] })).toEqual([
			"a",
			"B",
			'b "quoted" o\'one',
		]);
		const first = await Pages.findCursor({
			orderBy: [{ key: "title.en", direction: "desc" }],
			limit: 1,
		});
		expect(first.items.map((page) => page.title.pt)).toEqual(["B"]);
		const rest = await Pages.findCursor({
			orderBy: [{ key: "title.en", direction: "desc" }],
			after: first.next as string,
		});
		expect(rest.items.length).toBe(2);
	});

	it("serves an order by one language from its index (#677)", async () => {
		await client.unsafe("SET enable_seqscan = off");
		const queries: [string, unknown[]][] = [];
		const Logged = repositoryOf({
			entity: Page,
			provider: drizzleProvider({
				db: drizzle({
					client,
					logger: {
						logQuery: (query, params) => queries.push([query, params]),
					},
				}),
				tables: { Page: table },
			}),
			actions: ["findMany"],
			indexes,
		});
		await Logged.findMany({ orderBy: [{ key: "title.pt" }] });
		const [query, params] = queries.at(-1) as [string, unknown[]];
		const plan = await client.unsafe(`EXPLAIN ${query}`, params as never);
		expect(JSON.stringify([...plan])).toContain("page_by_title");
	});
});
