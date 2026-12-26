import { afterAll, describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, repositoryOf, Serial } from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as pglite } from "drizzle-orm/pglite";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * The plans of the reads an index with an `orderBy` serves on Postgres (#500),
 * on PGlite and, with `AFORA_POSTGRES_URL`, on a server, whose collation is
 * usually not "C".
 */
class Row extends entityOf(
	blueprintOf((ctx) => ({
		team: ctx.string,
		name: ctx.optionalOf(ctx.string),
		rank: ctx.optionalOf(ctx.integer),
	})),
	{ name: "Row" },
) {}

class Numbered extends entityOf(
	blueprintOf((ctx) => ({ team: ctx.string })),
	{ name: "Numbered", id: Serial },
) {}

interface Sent {
	readonly query: string;
	readonly params: unknown[];
}

interface Store {
	readonly db: (sent: Sent[]) => never;
	readonly run: (statement: string) => Promise<unknown>;
	readonly explain: (sent: Sent) => Promise<string>;
}

const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_index_order_test_${process.pid}`;
const closing: (() => Promise<unknown>)[] = [];
afterAll(async () => {
	for (const close of closing) await close();
});

const logger = (sent: Sent[]) => ({
	logQuery: (query: string, params: unknown[]) => {
		sent.push({ query, params });
	},
});
const textOf = (rows: readonly Record<string, unknown>[]) =>
	rows.map((row) => row["QUERY PLAN"]).join("\n");
const EXPLAIN = "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)";

const stores: Record<string, () => Promise<Store>> = {
	pglite: async () => {
		const client = new PGlite();
		closing.push(() => client.close());
		return {
			db: (sent) => pglite(client, { logger: logger(sent) }) as never,
			run: (statement) => client.exec(statement),
			explain: async ({ query, params }) =>
				textOf((await client.query<never>(`${EXPLAIN} ${query}`, params)).rows),
		};
	},
	...(url === undefined
		? {}
		: {
				"a Postgres server": async () => {
					const client = new SQL(url, {
						max: 1,
						connection: { search_path: schema },
					} as never);
					closing.push(async () => {
						await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
						await client.close();
					});
					await client.unsafe(`CREATE SCHEMA ${schema}`);
					return {
						db: (sent: Sent[]) =>
							server({ client, logger: logger(sent) }) as never,
						run: (statement: string) => client.unsafe(statement),
						explain: async ({ query, params }: Sent) =>
							textOf(await client.unsafe(`${EXPLAIN} ${query}`, params)),
					};
				},
			}),
};

/** The most rows a node of the plan reads. */
const mostRead = (plan: string) =>
	Math.max(
		...[...plan.matchAll(/actual rows=([\d.]+)/g)].map(([, rows]) =>
			Number(rows),
		),
	);

for (const [on, open] of Object.entries(stores)) {
	describe(`an index with orderBy on ${on}`, () => {
		const opened = open();
		let round = 0;

		/** 3000 rows, 2000 of them of the team "b", many tied or without a value. */
		async function setup(
			orderBy: "name" | "rank" | "id",
			where: readonly "team"[] = ["team"],
		) {
			const store = await opened;
			round += 1;
			const name = `ordered_${round}`;
			const indexes = { byTeam: { where, orderBy } };
			const table = drizzleTableOf(Row, {
				dialect: "postgres",
				name,
				indexes,
			});
			for (const statement of createStatementsOf(
				[table],
				"postgres" as never,
				true,
			))
				await store.run(statement);
			await store.run(
				`INSERT INTO "${name}" ("id", "createdAt", "team", "name", "rank") SELECT '01900000-0000-7000-8000-' || lpad(i::text, 12, '0'), '2026-01-01T00:00:00.000Z', CASE WHEN i % 3 = 0 THEN 'a' ELSE 'b' END, CASE WHEN i % 7 = 0 THEN NULL ELSE (ARRAY['a', 'B', 'é', 'Z'])[1 + i % 4] || (i % 25) END, CASE WHEN i % 7 = 0 THEN NULL ELSE i % 100 END FROM generate_series(1, 3000) AS i`,
			);
			await store.run(`ANALYZE "${name}"`);
			const sent: Sent[] = [];
			const Rows = repositoryOf({
				entity: Row,
				provider: drizzleProvider({
					db: store.db(sent),
					tables: { Row: table },
				}),
				actions: ["findMany", "findCursor", "forEachPage"],
				indexes,
			});
			const plan = () => store.explain(sent.at(-1) as Sent);
			return { Rows, plan, name, run: store.run };
		}

		for (const key of ["name", "rank", "id"] as const) {
			for (const direction of ["asc", "desc"] as const) {
				it(`a cursor by ${key} ${direction} reads its page and sorts nothing (#500)`, async () => {
					const { Rows, plan } = await setup(key);
					const query = {
						where: { team: "b" },
						orderBy: [
							{ key, direction },
							...(key === "id" ? [] : [{ key: "id", direction } as const]),
						],
						limit: 20,
					};
					const first = await Rows.findCursor(query);
					expect(first.items.length).toBe(20);
					const plans = [await plan()];
					await Rows.findCursor({ ...query, after: first.next as string });
					plans.push(await plan());
					for (const one of plans) {
						expect(one).toContain("by_team");
						expect(one).not.toContain("Sort");
						expect(mostRead(one)).toBe(21);
					}
				});
			}
		}

		it("a cursor whose order leaves the id out sorts nothing ascending, and only ties descending (#500)", async () => {
			const { Rows, plan } = await setup("rank");
			const query = { where: { team: "b" }, limit: 20 };
			await Rows.findCursor({ ...query, orderBy: [{ key: "rank" }] });
			expect(await plan()).not.toContain("Sort");
			await Rows.findCursor({
				...query,
				orderBy: [{ key: "rank", direction: "desc" }],
			});
			const descending = await plan();
			expect(descending).toContain("Presorted Key: rank");
			expect(mostRead(descending)).toBeLessThan(100);
		});

		it("a walk by cursor gives every row once, in the order of findMany (#500)", async () => {
			const { Rows } = await setup("name");
			for (const direction of ["asc", "desc"] as const) {
				const query = {
					where: { team: "b" },
					orderBy: [{ key: "name", direction }],
				} as const;
				const walked: string[] = [];
				await Rows.forEachPage({ ...query, limit: 300 }, (items) => {
					walked.push(...items.map(({ id }) => id));
				});
				const all = await Rows.findMany(query);
				expect(walked).toEqual(all.map(({ id }) => id));
				// By code point, a missing value before every other.
				const names = all.map(({ name }) => name ?? "");
				const sorted = [...names].sort((a, b) =>
					Buffer.compare(Buffer.from(a), Buffer.from(b)),
				);
				expect(names).toEqual(direction === "asc" ? sorted : sorted.reverse());
			}
		});

		it("a range and the exact start of a text read their part of the index (#500)", async () => {
			const { Rows, plan } = await setup("name");
			for (const name of [
				{ gte: "B", lt: "C" },
				{ startsWith: "B1", exact: true },
			]) {
				await Rows.findMany({
					where: { team: "b", name },
					orderBy: [{ key: "name" }],
					limit: 20,
				});
				const read = await plan();
				expect(read).toMatch(/Index Cond: .*name.*>=.*name.*</);
				expect(read).not.toContain("Sort");
				expect(mostRead(read)).toBe(20);
			}
		});

		it("an index of an earlier version sorts, until it is replaced as the README says (#500)", async () => {
			const { Rows, plan, name, run } = await setup("name");
			await run(`DROP INDEX "${name}_by_team"`);
			await run(`CREATE INDEX "${name}_by_team" ON "${name}" ("team", "name")`);
			const read = async () => {
				await Rows.findCursor({
					where: { team: "b" },
					orderBy: [{ key: "name" }],
					limit: 20,
				});
				return plan();
			};
			const before = await read();
			expect(before).toContain("Sort");
			expect(mostRead(before)).toBeGreaterThanOrEqual(2000);
			for (const statement of [
				`CREATE INDEX CONCURRENTLY "${name}_by_team_new" ON "${name}" ("team", "name" COLLATE "C" ASC NULLS FIRST, "id" COLLATE "C")`,
				`DROP INDEX CONCURRENTLY "${name}_by_team"`,
				`ALTER INDEX "${name}_by_team_new" RENAME TO "${name}_by_team"`,
			])
				await run(statement);
			const after = await read();
			expect(after).not.toContain("Sort");
			expect(mostRead(after)).toBe(21);
		});

		it("a walk by a text id is served by an index of it alone (#500)", async () => {
			const { Rows, plan } = await setup("id", []);
			const first = await Rows.findCursor({ limit: 20 });
			expect(await plan()).not.toContain("Sort");
			await Rows.findCursor({ limit: 20, after: first.next as string });
			const read = await plan();
			expect(read).toMatch(/_by_team|_pkey/);
			expect(read).toContain("Index Cond");
			expect(read).not.toContain("Sort");
		});

		it("an order by a Serial id is served by the primary key (#500)", async () => {
			const store = await opened;
			const table = drizzleTableOf(Numbered, {
				dialect: "postgres",
				name: "numbered",
			});
			for (const statement of createStatementsOf(
				[table],
				"postgres" as never,
				true,
			))
				await store.run(statement);
			await store.run(
				`INSERT INTO "numbered" ("createdAt", "team") SELECT '2026-01-01T00:00:00.000Z', 'a' FROM generate_series(1, 3000)`,
			);
			await store.run('ANALYZE "numbered"');
			const sent: Sent[] = [];
			const Rows = repositoryOf({
				entity: Numbered,
				provider: drizzleProvider({
					db: store.db(sent),
					tables: { Numbered: table },
				}),
				actions: ["findCursor"],
			});
			for (const direction of ["asc", "desc"] as const) {
				await Rows.findCursor({
					orderBy: [{ key: "id", direction }],
					limit: 20,
				});
				const read = await store.explain(sent.at(-1) as Sent);
				expect(read).toContain("numbered_pkey");
				expect(read).not.toContain("Sort");
			}
		});
	});
}
