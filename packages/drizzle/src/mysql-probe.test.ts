/*
 * What the design of the MySQL dialect takes for granted of the servers (#681),
 * asked of `mysql2` alone. A case that fails here is a decision to look at
 * again, not a case to work around.
 */
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { PoolConnection } from "mysql2/promise";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

type Row = Record<string, unknown>;

/** The error a statement ends in. */
const failureOf = (statement: Promise<unknown>) =>
	statement.then(
		() => {
			throw new Error("the statement did not fail");
		},
		(error: unknown) => error as { errno: number; message: string },
	);

/** Whether `statement` is still waiting after a while. */
async function waits(statement: Promise<unknown>): Promise<boolean> {
	let done = false;
	const settle = () => {
		done = true;
	};
	statement.then(settle, settle);
	await Bun.sleep(300);
	return !done;
}

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`the probe on ${server}`, () => {
		const maria = server === "MariaDB";
		let database: ScratchDatabase;
		beforeAll(async () => {
			database = await scratchDatabase(url as string, "probe");
		});
		afterAll(async () => {
			await database?.drop();
		});

		const rows = async (
			on: { query: PoolConnection["query"] },
			text: string,
			values?: unknown[],
		): Promise<Row[]> => (await on.query(text, values))[0] as Row[];
		const run = (text: string, values?: unknown[]) =>
			rows(database.pool, text, values);
		/** `work` over connections of its own, rolled back and closed after. */
		async function connected(
			count: number,
			work: (...connections: PoolConnection[]) => Promise<void>,
		) {
			const connections: PoolConnection[] = [];
			try {
				for (let index = 0; index < count; index++)
					connections.push(await database.pool.getConnection());
				await work(...connections);
			} finally {
				for (const connection of connections) connection.destroy();
			}
		}
		const begin = async (connection: PoolConnection) => {
			await connection.query("set transaction isolation level read committed");
			await connection.beginTransaction();
		};
		const valuesOf = async (table: string) =>
			(await run(`select v from ${table} order by v`)).map((row) => row.v);

		test("read committed set before begin holds for that transaction only (#681)", async () => {
			await run("create table p1 (id int primary key, v int)");
			await run("insert into p1 values (1, 0)");
			await connected(2, async (reader, writer) => {
				const read = async () =>
					(await rows(reader as PoolConnection, "select v from p1"))[0]?.v;
				const write = () => writer?.query("update p1 set v = v + 1");

				await begin(reader as PoolConnection);
				expect(await read()).toBe(0);
				await write();
				expect(await read()).toBe(1);
				await reader?.commit();

				// The next transaction of the connection is repeatable read again.
				await reader?.beginTransaction();
				expect(await read()).toBe(1);
				await write();
				expect(await read()).toBe(1);
				await reader?.commit();
			});
		});

		test("a locking read checks its condition again after a wait (#681)", async () => {
			await run("create table p2 (id int primary key, state varchar(10))");
			await run("insert into p2 values (1, 'free')");
			await connected(2, async (first, second) => {
				const claim = (connection: PoolConnection) =>
					rows(
						connection,
						"select id from p2 where id = 1 and state = 'free' for update",
					);
				await begin(first as PoolConnection);
				await begin(second as PoolConnection);
				expect(await claim(first as PoolConnection)).toHaveLength(1);
				await first?.query("update p2 set state = 'taken' where id = 1");
				const other = claim(second as PoolConnection);
				expect(await waits(other)).toBe(true);
				await first?.commit();
				expect(await other).toHaveLength(0);
			});
		});

		test("utf8mb4_0900_bin keeps case, accents and trailing spaces apart (#681)", async () => {
			await run(
				"create table p3 (v varchar(10) character set utf8mb4 collate utf8mb4_0900_bin unique)",
			);
			for (const value of ["a", "a ", "A", "á"])
				await run("insert into p3 values (?)", [value]);
			expect(await run("select v from p3")).toHaveLength(4);
			expect(await run("select v from p3 where v = ?", ["a"])).toHaveLength(1);
			expect((await failureOf(run("insert into p3 values ('a')"))).errno).toBe(
				1062,
			);
		});

		const binary = "character set utf8mb4 collate utf8mb4_0900_bin";

		test("768 characters can be unique and an index takes 3072 bytes (#681)", async () => {
			await run(`create table p4 (v varchar(768) ${binary} unique)`);
			const wide = "🙂".repeat(768);
			await run("insert into p4 values (?)", [wide]);
			expect(
				(await failureOf(run("insert into p4 values (?)", [wide]))).errno,
			).toBe(1062);
			await run(
				`create table p4b (a varchar(255) ${binary}, b varchar(512) ${binary}, unique key u (a, b))`,
			);
			const over = `create table p4c (a varchar(255) ${binary}, b varchar(768) ${binary}, unique key u (a, b))`;
			if (maria) {
				// MariaDB takes it, as a hash index, which orders nothing.
				await run(over);
				const [index] = await run("show index from p4c");
				expect(index?.Index_type).toBe("HASH");
			} else expect((await failureOf(run(over))).errno).toBe(1071);
			await run("create table p4d (v varchar(3) character set utf8mb4)");
			await connected(1, async (connection) => {
				await connection?.query("set session sql_mode = 'STRICT_TRANS_TABLES'");
				const long = connection?.query("insert into p4d values ('abcd')");
				expect((await failureOf(long as Promise<unknown>)).errno).toBe(1406);
			});
		});

		test("the message of a duplicate ends with the index (#681)", async () => {
			await run(
				`create table p5 (id varchar(50) primary key, v varchar(100) ${binary}, a int, b int, unique key p5_v (v), unique key p5_a_b (a, b))`,
			);
			const insert = (values: unknown[]) =>
				run("insert into p5 values (?, ?, ?, ?)", values);
			const pattern = / for key '(?:[^'.]*\.)?([^'.]+)'$/;
			const hostile = "x' for key 'PRIMARY'\nfor key 'x'";
			await insert(["1", hostile, 1, 1]);
			const named = async (values: unknown[]) => {
				const { errno, message } = await failureOf(insert(values));
				expect(errno).toBe(1062);
				return pattern.exec(message)?.[1];
			};
			expect(await named(["1", "other", 2, 2])).toBe("PRIMARY");
			expect(await named(["2", hostile, 2, 2])).toBe("p5_v");
			expect(await named(["3", "third", 1, 1])).toBe("p5_a_b");
		});

		test("an index name over 64 characters is refused (#681)", async () => {
			await run("create table p6 (v int)");
			await run(`create index ${"a".repeat(64)} on p6 (v)`);
			const failure = await failureOf(
				run(`create index ${"b".repeat(65)} on p6 (v)`),
			);
			expect(failure.errno).toBe(1059);
		});

		test("a virtual column over longtext takes the index of the pending rows (#681)", async () => {
			await run(
				`create table p7 (id int primary key auto_increment, n longtext ${binary}, n_folded longtext ${binary}, n_folded_pending tinyint as (case when n_folded is null and n is not null then 1 end) virtual)`,
			);
			await run("create index p7_pending on p7 (n_folded_pending)");
			await run(
				`insert into p7 (n, n_folded) values ${Array(200).fill("('a', 'a')").join(", ")}, ('b', null)`,
			);
			await run("analyze table p7");
			const query = "select id from p7 where n_folded_pending = 1";
			expect(await run(query)).toHaveLength(1);
			const [plan] = await run(`explain ${query}`);
			expect(plan?.key).toBe("p7_pending");
		});

		test("JSON is written, read as text, and its null is SQL NULL (#681)", async () => {
			await run("create table p8 (v json)");
			const stored = { a: null, b: "7", c: [1.5, true], d: "é🙂" };
			await run("insert into p8 values (?)", [JSON.stringify(stored)]);
			const [row] = await run(
				"select cast(v as char) as v, json_value(v, '$.a') as a, json_value(v, '$.b') as b from p8",
			);
			expect(JSON.parse(row?.v as string)).toEqual(stored);
			expect(row?.a).toBeNull();
			expect(row?.b).toBe("7");
		});

		test("UPDATE has no RETURNING and IN takes no LIMIT (#681)", async () => {
			await run("create table p9 (id int)");
			const returning = await failureOf(
				run("update p9 set id = 1 returning id"),
			);
			expect(returning.errno).toBe(1064);
			const limit = await failureOf(
				run("select id from p9 where id in (select id from p9 limit 1)"),
			);
			expect(limit.errno).toBe(1235);
		});

		test("a duplicate leaves its transaction open (#681)", async () => {
			await run("create table p10 (v int primary key)");
			await connected(1, async (connection) => {
				const on = connection as PoolConnection;
				await begin(on);
				await on.query("insert into p10 values (1)");
				await failureOf(on.query("insert into p10 values (1)"));
				await on.query("insert into p10 values (2)");
				expect(await valuesOf("p10")).toEqual([]);
				await on.commit();
			});
			expect(await valuesOf("p10")).toEqual([1, 2]);
		});

		test("after a deadlock the savepoint is gone and a write commits itself (#681)", async () => {
			await run("create table p11 (id int primary key, v int)");
			await run("insert into p11 values (1, 0), (2, 0)");
			await connected(2, async (first, second) => {
				const on = [first, second] as PoolConnection[];
				const touch = (connection: number, id: number) =>
					(on[connection] as PoolConnection).query(
						`update p11 set v = v + 1 where id = ${id}`,
					);
				for (const connection of on) {
					await begin(connection);
					await connection.query("savepoint sp");
				}
				await touch(0, 1);
				await touch(1, 2);
				const results = await Promise.allSettled([touch(0, 2), touch(1, 1)]);
				const lost = results.findIndex(
					(result) => result.status === "rejected",
				);
				expect(
					results.filter((each) => each.status === "rejected"),
				).toHaveLength(1);
				expect((results[lost] as PromiseRejectedResult).reason.errno).toBe(
					1213,
				);
				const victim = on[lost] as PoolConnection;
				expect(
					(await failureOf(victim.query("rollback to savepoint sp"))).errno,
				).toBe(1305);
				await victim.query("insert into p11 values (3, 0)");
				await victim.rollback();
				expect(await run("select id from p11 where id = 3")).toHaveLength(1);
			});
		});

		test("a lock wait timeout keeps the transaction (#681)", async () => {
			const [setting] = await run(
				"show global variables like 'innodb_rollback_on_timeout'",
			);
			expect(setting?.Value).toBe("OFF");
			await run("create table p12 (id int primary key, v int)");
			await run("insert into p12 values (1, 0)");
			await connected(2, async (holder, waiter) => {
				await begin(holder as PoolConnection);
				await holder?.query("update p12 set v = 1 where id = 1");
				await waiter?.query("set session innodb_lock_wait_timeout = 1");
				await begin(waiter as PoolConnection);
				await waiter?.query("insert into p12 values (2, 0)");
				const blocked = waiter?.query("update p12 set v = 2 where id = 1");
				expect((await failureOf(blocked as Promise<unknown>)).errno).toBe(1205);
				// Still the same transaction: the first write is there, and not committed.
				expect(
					await rows(
						waiter as PoolConnection,
						"select id from p12 where id = 2",
					),
				).toHaveLength(1);
				expect(await run("select id from p12 where id = 2")).toHaveLength(0);
				await waiter?.rollback();
			});
			expect(await run("select id from p12")).toHaveLength(1);
		});

		test("two that lost an insert deadlock when both update the row (#681)", async () => {
			await run("create table p13 (id int primary key, v int)");
			await connected(3, async (first, second, third) => {
				const [winner, ...losers] = [first, second, third] as PoolConnection[];
				for (const connection of [winner, ...losers])
					await begin(connection as PoolConnection);
				await winner?.query("insert into p13 values (1, 0)");
				const inserts = losers.map((connection) =>
					failureOf(connection.query("insert into p13 values (1, 0)")),
				);
				await Bun.sleep(300);
				await winner?.commit();
				for (const failure of await Promise.all(inserts))
					expect(failure.errno).toBe(1062);
				const updates = await Promise.allSettled(
					losers.map(async (connection) => {
						await connection.query("update p13 set v = v + 1 where id = 1");
						await connection.commit();
					}),
				);
				const failed = updates.filter((each) => each.status === "rejected");
				expect(failed).toHaveLength(1);
				expect((failed[0] as PromiseRejectedResult).reason.errno).toBe(1213);
			});
		});

		test("DDL commits the open transaction (#681)", async () => {
			await run("create table p14 (v int)");
			await connected(1, async (connection) => {
				await begin(connection as PoolConnection);
				await connection?.query("insert into p14 values (1)");
				await connection?.query("create table p14b (v int)");
				await connection?.rollback();
			});
			expect(await valuesOf("p14")).toEqual([1]);
		});

		test("NULL comes first ascending and last descending (#681)", async () => {
			await run("create table p15 (v int)");
			await run("insert into p15 values (2), (null), (1)");
			const order = async (direction: string) =>
				(await run(`select v from p15 order by v ${direction}`)).map(
					(row) => row.v,
				);
			expect(await order("asc")).toEqual([null, 1, 2]);
			expect(await order("desc")).toEqual([2, 1, null]);
		});

		test("datetime(3) keeps the milliseconds, before 1970 too (#681)", async () => {
			await run("create table p16 (v datetime(3))");
			const stored = ["1969-12-31 23:59:59.999", "2026-03-29 01:30:00.007"];
			for (const value of stored)
				await run("insert into p16 values (?)", [value]);
			const read = await run(
				"select cast(v as char) as v, timestampdiff(microsecond, '1970-01-01', v) as us from p16 order by v",
			);
			expect(read.map((row) => row.v)).toEqual(stored);
			expect(read.map((row) => Number(row.us))).toEqual(
				stored.map((value) => Date.parse(`${value.replace(" ", "T")}Z`) * 1000),
			);
			const [added] = await run(
				"select cast(date_add('1970-01-01', interval -1 second) as char) as v",
			);
			expect(added?.v).toBe("1969-12-31 23:59:59");
		});

		test("a decimal sum of doubles is the sum of their shortest texts (#681)", async () => {
			const values = [
				0.1,
				0.2,
				0.1 + 0.2,
				1 / 3,
				Math.PI,
				-0.7,
				123456789.12345678,
				1e-13,
				1.234567890123457e-13,
				9.999999999999999e33,
				1e15,
				1e16,
				-2.5e22,
			];
			await run("create table p17 (i int, x double)");
			for (const [index, value] of values.entries())
				await run("insert into p17 values (?, ?)", [index, value]);
			const decimal = "cast(cast(x as char) as decimal(65,30))";
			// Each value alone: the text the server casts from is the double's own.
			const each = await run(
				`select cast(x as char) as t, cast(${decimal} as char) as d from p17 order by i`,
			);
			expect(each.map((row) => Number(row.t))).toEqual(values);
			expect(each.map((row) => Number(row.d))).toEqual(values);
			const [total] = await run(
				`select cast(sum(${decimal}) as char) as s from p17`,
			);
			expect(total?.s).toBe(exactSum(values));
		});

		test("a counter upserted by many connections loses no number (#681)", async () => {
			await run(
				`create table p18 (counter varchar(768) ${binary} primary key, value bigint not null)`,
			);
			const next = async () => {
				const connection = await database.pool.getConnection();
				try {
					await begin(connection);
					await connection.query(
						"insert into p18 values ('c', 1) on duplicate key update value = value + 1",
					);
					const [row] = await rows(connection, "select value from p18");
					await connection.commit();
					return row?.value as number;
				} finally {
					connection.release();
				}
			};
			const numbers = await Promise.all(Array.from({ length: 50 }, next));
			expect(numbers.toSorted((a, b) => a - b)).toEqual(
				Array.from({ length: 50 }, (_, index) => index + 1),
			);
		});

		test("Drizzle gives insertId and counts as numbers, sums as text (#681)", async () => {
			await run(
				"create table p19 (id bigint primary key auto_increment, v bigint)",
			);
			const db = drizzle({ client: database.pool });
			const [header] = (await db.execute(
				sql.raw("insert into p19 (v) values (2), (3)"),
			)) as unknown as [{ insertId: number }];
			expect(header.insertId).toBe(1);
			const [found] = (await db.execute(
				sql.raw(
					"select count(*) as n, sum(v) as s, max(id) as m, cast(sum(v) as char) as t from p19",
				),
			)) as unknown as [Row[]];
			expect(found[0]).toEqual({ n: 2, s: "5", m: 2, t: "5" });
		});
	});
}

/** The exact sum of `values` as their shortest texts write them, at scale 30. */
function exactSum(values: readonly number[]): string {
	const SCALE = 30;
	let total = 0n;
	for (const value of values) {
		const [digits = "", exponent = "0"] = String(value).split("e");
		const [whole = "", fraction = ""] = digits.split(".");
		const shift = SCALE + Number(exponent) - fraction.length;
		total += BigInt(whole + fraction) * 10n ** BigInt(shift);
	}
	const text = (total < 0n ? -total : total)
		.toString()
		.padStart(SCALE + 1, "0");
	const sign = total < 0n ? "-" : "";
	return `${sign}${text.slice(0, -SCALE)}.${text.slice(-SCALE)}`;
}

// GitHub sets GITHUB_JOB, so a variable lost or misspelled cannot make the
// required job pass with the suites of the servers skipped.
test("the required job really reaches both servers (#681)", () => {
	if (process.env.GITHUB_JOB !== "packages") return;
	for (const { url } of MYSQL_SERVERS) expect(url).toBeDefined();
});

test("the CI job sets both databases (#681)", async () => {
	const ci = await Bun.file(
		join(import.meta.dir, "../../../.github/workflows/ci.yml"),
	).text();
	const job = (
		Bun.YAML.parse(ci) as {
			jobs: Record<
				string,
				{
					readonly env: Record<string, string>;
					readonly services: Record<
						string,
						{ readonly image: string; readonly options?: string }
					>;
					readonly "continue-on-error"?: unknown;
				}
			>;
		}
	).jobs.packages;
	expect(job?.["continue-on-error"]).toBeUndefined();
	for (const [service, variable] of [
		["mysql", "AFORA_MYSQL_URL"],
		["mariadb", "AFORA_MARIADB_URL"],
	] as const) {
		expect(job?.services[service]?.image).toMatch(/@sha256:[0-9a-f]{64}$/);
		expect(job?.services[service]?.options).toContain("--health-cmd");
		expect(job?.env[variable]).toStartWith("mysql://");
	}
});
