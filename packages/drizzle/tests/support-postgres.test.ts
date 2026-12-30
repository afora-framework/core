/**
 * The kits on a Postgres server, at `AFORA_POSTGRES_URL`: PGlite runs them in
 * `src/`, and `docs/support.md` says what a server did (#692).
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	Delivery,
	DeliveryIndexes,
	deliveryContract,
	IdempotencyContractOrder,
	IdempotencyKey,
	idempotencyContract,
} from "@afora/core/experimental";
import { providerContract } from "@afora/core/testing";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { PgDialect } from "drizzle-orm/pg-core";
import { recorded } from "../../../tests/support/record";
import { createStatementsOf } from "../src/create-table";
import { drizzleProvider, drizzleTableOf } from "../src/index";
import {
	onlyCases,
	SEARCH_CASES,
	searchedTable,
	TEXT_CASES,
} from "./kit-search";
import { freshTables } from "./postgres-tables";

// The case of the 1,000 deliveries makes thousands of statements.
setDefaultTimeout(120_000);

const url = process.env.AFORA_POSTGRES_URL;

describe.skipIf(!url)("on a Postgres server", () => {
	const schema = `afora_support_${process.pid}`;
	let made: SQL | undefined;
	let round = 0;

	/** A schema of its own, so nothing of another run is met. */
	const client = async () => {
		if (made === undefined) {
			made = new SQL(
				url as string,
				{
					max: 10,
					connection: { search_path: schema, lock_timeout: "10s" },
				} as never,
			);
			await made.unsafe(`CREATE SCHEMA ${schema}`);
		}
		return made;
	};
	// Registered before the cleanup, so a slow one does not lose the report.
	const runner = recorded("postgres", { describe, it, expect });

	afterAll(async () => {
		// A table at a time: one DROP of them all takes more locks than a server has.
		const tables: { name: string }[] =
			(await made?.unsafe(
				`SELECT tablename AS name FROM pg_tables WHERE schemaname = '${schema}'`,
			)) ?? [];
		for (let at = 0; at < tables.length; at += 50) {
			const names = tables
				.slice(at, at + 50)
				.map(({ name }) => `${schema}."${name}"`);
			await made?.unsafe(`DROP TABLE IF EXISTS ${names.join(", ")} CASCADE`);
		}
		await made?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await made?.close();
	}, 600_000);

	providerContract(
		runner,
		async () => {
			const sql = await client();
			round += 1;
			const { tables } = await freshTables(round, (statements) =>
				sql.unsafe(statements),
			);
			await sql.unsafe("DROP TABLE IF EXISTS afora_migrations");
			return drizzleProvider({
				db: drizzle({ client: sql }),
				tables,
				migrations: "apply",
			});
		},
		{ indexes: true },
	);

	onlyCases(TEXT_CASES, runner, async () => {
		const sql = await client();
		round += 1;
		const { tables } = await freshTables(round, (statements) =>
			sql.unsafe(statements),
		);
		return drizzleProvider({
			db: drizzle({ client: sql }),
			tables,
			text: { Accounts: ["name"] },
		});
	});

	onlyCases(SEARCH_CASES, runner, async () => {
		const sql = await client();
		round += 1;
		const { table, statements } = searchedTable(
			"postgres",
			`searched_${round}`,
			new PgDialect(),
		);
		for (const statement of statements) await sql.unsafe(statement);
		return drizzleProvider({
			db: drizzle({ client: sql }),
			tables: { Accounts: table },
		});
	});

	/** A provider over tables made for the entities of a kit. */
	const derived = async (
		entities: Readonly<Record<string, Parameters<typeof drizzleTableOf>[0]>>,
	) => {
		const sql = await client();
		round += 1;
		const tables = Object.fromEntries(
			Object.entries(entities).map(([key, entity]) => [
				key,
				drizzleTableOf(entity, {
					dialect: "postgres",
					name: `${key.toLowerCase()}_${round}`,
					...(key === "Delivery" ? { indexes: DeliveryIndexes } : {}),
				}),
			]),
		);
		for (const statement of createStatementsOf(
			Object.values(tables),
			new PgDialect() as never,
		)) {
			await sql.unsafe(statement);
		}
		return drizzleProvider({ db: drizzle({ client: sql }), tables });
	};

	deliveryContract(runner, () => derived({ Delivery }));
	idempotencyContract(runner, () =>
		derived({ IdempotencyKey, IdempotencyContractOrder }),
	);
});
