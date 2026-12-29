/*
 * The MySQL and MariaDB servers the tests of the dialect run on (#681). A suite
 * whose server has no variable is skipped, as those of Postgres are.
 */
import { createPool, type Pool } from "mysql2/promise";

export const MYSQL_SERVERS = [
	{ name: "MySQL", url: process.env.AFORA_MYSQL_URL },
	{ name: "MariaDB", url: process.env.AFORA_MARIADB_URL },
] as const;

export interface ScratchDatabase {
	/** A pool over the database. */
	readonly pool: Pool;
	/** Drops the database and ends the pool. */
	drop(): Promise<void>;
}

/**
 * A database of its own, named after the one of `url`, `suffix` and the
 * process, on the server of `url`.
 */
export async function scratchDatabase(
	url: string,
	suffix: string,
): Promise<ScratchDatabase> {
	const target = new URL(url);
	const name = `${target.pathname.slice(1) || "afora"}_${suffix}_${process.pid}`;
	target.pathname = "";
	const server = createPool({ uri: target.href, connectionLimit: 1 });
	await server.query(`drop database if exists \`${name}\``);
	await server.query(`create database \`${name}\` character set utf8mb4`);
	target.pathname = name;
	const pool = createPool({ uri: target.href, connectionLimit: 8 });
	return {
		pool,
		async drop() {
			await pool.end();
			await server.query(`drop database \`${name}\``);
			await server.end();
		},
	};
}

/** Waits until a statement in the database of `pool` waits for a lock. */
export async function lockWait(pool: Pool): Promise<void> {
	// MySQL reads innodb_trx anew only after 100 ms without a read of it.
	for (let tries = 0; tries < 40; tries++) {
		const [rows] = await pool.query(
			"select count(*) as total from information_schema.innodb_trx t join information_schema.processlist p on p.id = t.trx_mysql_thread_id where t.trx_state = 'LOCK WAIT' and p.db = database()",
		);
		if (Number((rows as { total: unknown }[])[0]?.total) > 0) return;
		await Bun.sleep(150);
	}
	throw new Error("nothing waited for a lock");
}
