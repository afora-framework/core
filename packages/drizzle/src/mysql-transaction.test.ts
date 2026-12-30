import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	RepositoryDeadlock,
	RepositoryUniqueViolation,
} from "@afora/core";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "@afora/core/adapters";
import { MySqlDialect, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2/promise";
import {
	lockWait,
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { isOutOfRange } from "./driver-error";
import { drizzleProvider, drizzleTableOf } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* Transactions, locks and driver errors over MySQL and MariaDB (#681). */

class Meter extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string, total: ctx.integer })),
	{ name: "Meter", unique: ["code"] },
) {}

const contextOf = (name: string, more: object = {}) =>
	({
		entity: Meter,
		name,
		unique: ["id", "code"],
		env: {},
		...more,
	}) as unknown as RepositoryContext;

const context = contextOf("Meter");

const meter = (id: string, more: Record<string, unknown> = {}) => ({
	id,
	code: id,
	createdAt: "2026-01-01T00:00:00.000Z",
	total: 1,
	...more,
});

const failureOf = (work: unknown): Promise<unknown> =>
	Promise.resolve(work).then(
		() => undefined,
		(error: unknown) => error,
	);

type Transaction = NonNullable<IRepositoryProvider["transaction"]>;

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`transactions on ${server}`, () => {
		let scratch: ScratchDatabase;
		let address: string;
		const pools: Pool[] = [];
		const table = drizzleTableOf(Meter, { dialect: "mysql" });
		const tables = {
			Meter: table,
			Loose: mysqlTable("loose", {
				id: varchar("id", { length: 255 }).primaryKey(),
				code: varchar("code", { length: 255 }),
			}),
		};

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "transaction");
			for (const statement of [
				...createStatementsOf([table], new MySqlDialect() as never),
				"create table loose (id varchar(255) primary key, code datetime) collate utf8mb4_0900_bin",
				"create table tiny (n tinyint)",
			])
				await scratch.pool.query(statement);
			const [rows] = await scratch.pool.query("select database() as name");
			const target = new URL(url as string);
			target.pathname = (rows as { name: string }[])[0]?.name as string;
			address = target.href;
		});
		afterAll(async () => {
			for (const pool of pools) await pool.end();
			await scratch?.drop();
		});

		/** A provider over a pool of one connection, set by `statement`. */
		const single = (statement?: string) => {
			const pool = createPool({ uri: address, connectionLimit: 1 });
			if (statement)
				pool.on("connection", (connection) => {
					connection.query(statement);
				});
			pools.push(pool);
			const provider = drizzleProvider({ db: drizzle(pool), tables });
			const transaction = provider.transaction as Transaction;
			return { pool, provider, transaction };
		};

		const seeded = async () => {
			await scratch.pool.query("delete from meter");
			const { provider } = single();
			await provider.insert(context, meter("1"));
			await provider.insert(context, meter("2"));
		};

		const storedOf = async () => {
			const [rows] = await scratch.pool.query(
				"select id, total from meter order by id",
			);
			return Object.fromEntries(
				(rows as { id: string; total: number }[]).map((row) => [
					row.id,
					row.total,
				]),
			);
		};

		/**
		 * The connection of `pool` is as it was: in no transaction, committing
		 * each statement, with the isolation of the server.
		 */
		const firstState = async (pool: Pool) => {
			const [rows] = await pool.query(
				"select connection_id() as id, @@autocommit as autocommit, @@transaction_isolation as isolation, @@global.transaction_isolation as global",
			);
			const [state] = rows as Record<string, unknown>[];
			expect(Number(state?.autocommit)).toBe(1);
			expect(state?.isolation).toBe(state?.global);
			await Bun.sleep(150);
			const [open] = await scratch.pool.query(
				"select count(*) as total from information_schema.innodb_trx where trx_mysql_thread_id = ?",
				[state?.id],
			);
			expect(Number((open as { total: unknown }[])[0]?.total)).toBe(0);
		};

		/**
		 * Two transactions that wait for each other's row. The first, which wrote
		 * less, is the one the server ends, as `take` asks for the second row.
		 */
		const deadlock = async (take: (tx: IRepositoryProvider) => unknown) => {
			await seeded();
			const victim = single();
			const other = single();
			const first = Promise.withResolvers<void>();
			const second = Promise.withResolvers<void>();
			const lost = failureOf(
				victim.transaction(async (tx) => {
					await tx.update(context, meter("1", { total: 2 }));
					first.resolve();
					await second.promise;
					await take(tx);
				}),
			);
			const kept = other.transaction(async (tx) => {
				await first.promise;
				await tx.update(context, meter("2", { total: 3 }));
				for (let index = 0; index < 20; index++)
					await tx.insert(context, meter(`heavy-${index}`));
				second.resolve();
				await lockWait(scratch.pool);
				await tx.update(context, meter("1", { total: 3 }));
			});
			const [error] = await Promise.all([lost, kept]);
			expect(error).toBeInstanceOf(RepositoryDeadlock);
			const stored = await storedOf();
			expect([stored["1"], stored["2"]]).toEqual([3, 3]);
			await firstState(victim.pool);
			return Object.keys(stored).filter((id) => id.startsWith("after"));
		};

		const takeSecond = (tx: IRepositoryProvider) =>
			tx.update(context, meter("2", { total: 2 }));

		it("a deadlock is RepositoryDeadlock and nothing of the transaction stays, caught or not (#681)", async () => {
			expect(await deadlock(takeSecond)).toEqual([]);
			// Caught, with work after it.
			expect(
				await deadlock(async (tx) => {
					expect(await failureOf(takeSecond(tx))).toBeInstanceOf(
						RepositoryDeadlock,
					);
					expect(
						await failureOf(tx.insert(context, meter("after"))),
					).toBeInstanceOf(RepositoryDeadlock);
				}),
			).toEqual([]);
			// Caught, with nothing after it.
			expect(await deadlock((tx) => failureOf(takeSecond(tx)))).toEqual([]);
			// Caught around a nested transaction.
			expect(
				await deadlock(async (tx) => {
					expect(await failureOf(tx.transaction?.(takeSecond))).toBeInstanceOf(
						RepositoryDeadlock,
					);
					await failureOf(tx.insert(context, meter("after")));
					await failureOf(
						tx.transaction?.((inner) =>
							inner.insert(context, meter("after-nested")),
						),
					);
				}),
			).toEqual([]);
			// Caught inside the nested one.
			expect(
				await deadlock((tx) =>
					tx.transaction?.(async (inner) => {
						await failureOf(takeSecond(inner));
					}),
				),
			).toEqual([]);
		}, 30_000);

		it("queued operations of a lost transaction write nothing (#681)", async () => {
			expect(
				await deadlock(async (tx) => {
					const outcomes = await Promise.allSettled([
						takeSecond(tx),
						tx.insert(context, meter("after-1")),
						tx.insert(context, meter("after-2")),
						tx.transaction?.((inner) =>
							inner.insert(context, meter("after-3")),
						),
					]);
					for (const outcome of outcomes) {
						expect(outcome.status).toBe("rejected");
						expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
							RepositoryDeadlock,
						);
					}
				}),
			).toEqual([]);
		}, 30_000);

		it("a lock wait timeout commits nothing (#681)", async () => {
			await seeded();
			const waiting = single("set session innodb_lock_wait_timeout = 1");
			const holder = await scratch.pool.getConnection();
			try {
				await holder.beginTransaction();
				await holder.query("update meter set total = 5 where id = '2'");
				for (const caught of [false, true]) {
					const error = await failureOf(
						waiting.transaction(async (tx) => {
							await tx.insert(context, meter("after-1"));
							const update = takeSecond(tx);
							if (!caught) return update;
							await failureOf(update);
							await failureOf(tx.insert(context, meter("after-2")));
						}),
					);
					expect((error as Error).name).toBe("UnexpectedError");
					expect((error as { details: { code: string } }).details.code).toBe(
						"ER_LOCK_WAIT_TIMEOUT",
					);
					await firstState(waiting.pool);
				}
			} finally {
				await holder.rollback();
				holder.release();
			}
			expect(await storedOf()).toEqual({ "1": 1, "2": 1 });
		}, 30_000);

		it("a nested rollback keeps the outer one (#681)", async () => {
			await seeded();
			const { pool, transaction } = single();
			await transaction(async (tx) => {
				await tx.insert(context, meter("kept-1"));
				const boom = new Error("boom");
				expect(
					await failureOf(
						tx.transaction?.(async (inner) => {
							await inner.insert(context, meter("dropped"));
							throw boom;
						}),
					),
				).toBe(boom);
				expect(
					await failureOf(
						tx.transaction?.(async (inner) => {
							await inner.insert(context, meter("dropped"));
							await inner.insert(context, meter("1"));
						}),
					),
				).toBeInstanceOf(RepositoryUniqueViolation);
				await tx.transaction?.(
					(inner) =>
						inner.transaction?.((deeper) =>
							deeper.insert(context, meter("kept-2")),
						) as Promise<unknown>,
				);
			});
			expect(Object.keys(await storedOf())).toEqual([
				"1",
				"2",
				"kept-1",
				"kept-2",
			]);
			await firstState(pool);
		});

		it("lock holds the row (#681)", async () => {
			await seeded();
			const holder = single();
			const waiter = single();
			const held = Promise.withResolvers<void>();
			const read = () => ({ where: { id: "1" }, lock: true }) as never;
			const first = holder.transaction(async (tx) => {
				await tx.findOne(context, read());
				held.resolve();
				await lockWait(scratch.pool);
				await tx.update(context, meter("1", { total: 2 }));
			});
			const second = waiter.transaction(async (tx) => {
				await held.promise;
				return tx.findOne(context, read());
			});
			const [, seen] = await Promise.all([first, second]);
			expect(seen?.total).toBe(2);
		});

		it("a unique race names its key, a value holding `for key` included (#681)", async () => {
			await seeded();
			const code = "x' for key 'PRIMARY";
			const { transaction } = single();
			const other = await scratch.pool.getConnection();
			try {
				await other.beginTransaction();
				await other.query(
					"insert into meter (id, createdAt, code, total) values ('3', now(), ?, 1)",
					[code],
				);
				const outcome = transaction(async (tx) => {
					const error = await failureOf(
						tx.insert(context, meter("4", { code })),
					);
					// The statement alone is undone: the transaction goes on.
					await tx.insert(context, meter("5"));
					return error;
				});
				await lockWait(scratch.pool);
				await other.commit();
				const error = await outcome;
				expect(error).toBeInstanceOf(RepositoryUniqueViolation);
				expect((error as { details: unknown }).details).toEqual({
					key: "code",
				});
			} finally {
				await other.rollback();
				other.release();
			}
			expect(Object.keys(await storedOf())).toEqual(["1", "2", "3", "5"]);
		});

		it("a driver error holds no value nor SQL (#681)", async () => {
			const { provider } = single();
			const error = (await failureOf(
				provider.insert(contextOf("Loose"), {
					id: "1",
					code: "secret-value",
				}),
			)) as Error & { details: { code: string } };
			expect(error.name).toBe("UnexpectedError");
			// MySQL and MariaDB have a code each for it.
			expect(["ER_WRONG_VALUE", "ER_TRUNCATED_WRONG_VALUE"]).toContain(
				error.details.code,
			);
			const cause = error.cause as Error & Record<string, unknown>;
			const told = JSON.stringify([
				error.message,
				error.details,
				cause.message,
				cause.stack,
				{ ...cause },
			]);
			expect(told).not.toContain("secret");
			expect(told.toLowerCase()).not.toContain("insert into");
			expect("sql" in cause || "sqlMessage" in cause).toBe(false);

			const lacking = (await failureOf(
				provider.findOne(contextOf("Loose"), { where: { id: "1" } }).then(() =>
					drizzleProvider({
						db: drizzle(single().pool),
						tables: {
							Loose: mysqlTable("loose", {
								id: varchar("id", { length: 255 }).primaryKey(),
								absent: varchar("absent", { length: 255 }),
							}),
						},
					}).findMany(contextOf("Loose", { unique: ["id"] })),
				),
			)) as Error & { details: { code: string } };
			expect(lacking.details.code).toBe("ER_BAD_FIELD_ERROR");
			expect(lacking.message).toContain("app.migrate");
		});

		it("an out of range number and a missing table of counters are told apart (#681)", async () => {
			const out = await failureOf(
				scratch.pool.query("insert into tiny values (1000)"),
			);
			expect(isOutOfRange(out)).toBe(true);
			const wide = await failureOf(
				scratch.pool.query("select 9223372036854775807 + 1"),
			);
			expect(isOutOfRange(wide)).toBe(true);
			const { provider } = single();
			const error = await failureOf(
				provider.insert(
					contextOf("Meter", { sequences: { total: { per: "code" } } }),
					meter("9", { total: undefined }),
				),
			);
			expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
		});
	});
}
