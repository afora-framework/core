import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryDeadlock,
	RepositoryUniqueViolation,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2/promise";
import {
	lockWait,
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { mysqlDialect } from "./dialect/mysql";
import {
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";
import { sequencesDdlOf } from "./sequences";

/* `patch`, `increment` and sequences over MySQL and MariaDB (#681). */

class Meter extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string, total: ctx.integer })),
	{ name: "Meter", unique: ["code"] },
) {}

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
	})),
	{ name: "Deploy" },
) {}

const context = {
	entity: Meter,
	name: "Meter",
	unique: ["id", "code"],
	env: {},
} as unknown as RepositoryContext;

const meter = (id: string, more: Record<string, unknown> = {}) => ({
	id,
	code: id,
	createdAt: "2026-01-01T00:00:00.000Z",
	total: 1,
	...more,
});

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`increment on ${server}`, () => {
		let scratch: ScratchDatabase;
		let pool: Pool;
		const tables = {
			Meter: drizzleTableOf(Meter, { dialect: "mysql" }),
			Deploy: drizzleTableOf(Deploy, { dialect: "mysql" }),
			afora_sequences: drizzleSequencesTable("mysql"),
		};
		const provider = () => drizzleProvider({ db: drizzle(pool), tables });

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "increment");
			for (const statement of [
				...createStatementsOf(
					[tables.Meter, tables.Deploy],
					new MySqlDialect() as never,
				),
				sequencesDdlOf(mysqlDialect),
			])
				await scratch.pool.query(statement);
			const [rows] = await scratch.pool.query("select database() as name");
			const target = new URL(url as string);
			target.pathname = (rows as { name: string }[])[0]?.name as string;
			pool = createPool({ uri: target.href, connectionLimit: 20 });
		});
		afterAll(async () => {
			await pool?.end();
			await scratch?.drop();
		});

		const empty = async () => {
			for (const table of ["meter", "deploy", "afora_sequences"])
				await scratch.pool.query(`delete from \`${table}\``);
		};

		const storedOf = async () => {
			const [rows] = await scratch.pool.query(
				"select id, code, total from meter order by id",
			);
			return rows as { id: string; code: string; total: number }[];
		};

		/** Runs `write` while another connection holds what `statement` did. */
		const meanwhile = async <Result>(
			statement: string,
			write: () => Promise<Result>,
		): Promise<Result> => {
			const other = await scratch.pool.getConnection();
			try {
				await other.beginTransaction();
				await other.query(statement);
				const outcome = write();
				outcome.catch(() => {});
				await lockWait(scratch.pool);
				await other.commit();
				return await outcome;
			} finally {
				await other.rollback();
				other.release();
			}
		};

		it("20 increments that create one row count 20, and 50 count 50 (#681)", async () => {
			await empty();
			const meters = provider();
			for (const [round, calls] of [20, 50, 50, 50, 50].entries()) {
				const id = `round-${round}`;
				await Promise.all(
					Array.from({ length: calls }, () =>
						meters.increment?.(
							context,
							id,
							{ total: 1 },
							{ create: meter(id) },
						),
					),
				);
				expect((await storedOf()).find((row) => row.id === id)?.total).toBe(
					calls,
				);
			}
		}, 60_000);

		/*
		 * What happens today inside a caller's transaction: two that find no row
		 * both insert, the second finds the id taken and then waits for a lock it
		 * shares with others, and the database ends some of them.
		 */
		it("increments inside transactions that create one row may end in RepositoryDeadlock, and keep nothing (#681)", async () => {
			await empty();
			const meters = provider();
			let deadlocks = 0;
			for (let round = 0; round < 20; round++) {
				const id = `joined-${round}`;
				const outcomes = await Promise.allSettled(
					Array.from({ length: 20 }, () =>
						meters.transaction?.(
							(tx) =>
								tx.increment?.(
									context,
									id,
									{ total: 1 },
									{ create: meter(id) },
								) as Promise<unknown>,
						),
					),
				);
				const failed = outcomes.filter((each) => each.status === "rejected");
				for (const { reason } of failed as PromiseRejectedResult[])
					expect(reason).toBeInstanceOf(RepositoryDeadlock);
				deadlocks += failed.length;
				const stored = (await storedOf()).find((row) => row.id === id);
				expect(stored?.total).toBe(outcomes.length - failed.length);
			}
			expect(deadlocks).toBeGreaterThan(0);
		}, 60_000);

		it("a patch holds its where under concurrency (#681)", async () => {
			await empty();
			const meters = provider();
			await meters.insert(context, meter("1"));
			const patched = await meanwhile(
				"update meter set total = 5 where id = '1'",
				() =>
					meters.patch?.(
						context,
						"1",
						{ total: 9 },
						{ where: { total: 1 } },
					) as Promise<unknown>,
			);
			expect(patched).toBeUndefined();
			expect((await storedOf())[0]?.total).toBe(5);

			for (let round = 0; round < 5; round++) {
				await scratch.pool.query("update meter set total = 1");
				const outcomes = await Promise.all(
					Array.from({ length: 10 }, (_, index) =>
						meters.patch?.(
							context,
							"1",
							{ total: index + 2 },
							{ where: { total: 1 } },
						),
					),
				);
				const made = outcomes.filter((each) => each !== undefined);
				expect(made).toHaveLength(1);
				expect(made[0]?.total).toBe((await storedOf())[0]?.total);
			}
		});

		it("a duplicate on another unique key changes no row (#681)", async () => {
			await empty();
			const meters = provider();
			await meters.insert(context, meter("1", { code: "taken" }));
			const attempt = (at: typeof meters) =>
				at.increment?.(
					context,
					"2",
					{ total: 1 },
					{ create: meter("2", { code: "taken" }) },
				) as Promise<unknown>;
			for (const write of [
				() => attempt(meters),
				() => meters.transaction?.((tx) => attempt(tx as typeof meters)),
			]) {
				const error = await (write() as Promise<unknown>).catch(
					(caught: unknown) => caught,
				);
				expect(error).toBeInstanceOf(RepositoryUniqueViolation);
				expect((error as { details: unknown }).details).toEqual({
					key: "code",
				});
				expect(await storedOf()).toEqual([
					{ id: "1", code: "taken", total: 1 },
				]);
			}
			await meters.insert(context, meter("3"));
			await expect(
				meters.patch?.(context, "3", { code: "taken" }) as Promise<unknown>,
			).rejects.toBeInstanceOf(RepositoryUniqueViolation);
			expect((await storedOf()).map((row) => row.code)).toEqual(["taken", "3"]);
		});

		it("sequences repeat no number (#681)", async () => {
			await empty();
			const Deploys = repositoryOf({
				entity: Deploy,
				provider: provider(),
				actions: ["create"],
			});
			const made = await Promise.all(
				Array.from({ length: 60 }, (_, index) =>
					Deploys.create({ projectId: index % 3 === 0 ? "b" : "a" }),
				),
			);
			for (const [project, length] of [
				["a", 40],
				["b", 20],
			] as const) {
				expect(
					made
						.filter((item) => item.projectId === project)
						.map((item) => Number(item.number))
						.sort((a, b) => a - b),
				).toEqual(Array.from({ length }, (_, index) => index + 1));
			}
		});
	});
}
