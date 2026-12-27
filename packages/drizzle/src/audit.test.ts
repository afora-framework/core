import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	AuditIndexes,
	auditContract,
	auditContractEntities,
} from "@afora/core/experimental";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { createStatementsOf, type DdlDialect } from "./create-table";
import { type DrizzleTable, drizzleProvider, drizzleTableOf } from "./index";

const { AuditEntry, AuditContractDoc, AuditContractFolder } =
	auditContractEntities;

const statementsOf = (db: object, tables: object, postgres: boolean) =>
	createStatementsOf(
		Object.values(tables) as DrizzleTable[],
		(db as { readonly dialect: DdlDialect }).dialect,
		postgres,
	);

describe("on SQLite", () => {
	auditContract({ describe, it, expect }, () => {
		const client = new Database(":memory:");
		const db = drizzleSqlite({ client });
		const dialect = "sqlite" as const;
		const tables = {
			AuditEntry: drizzleTableOf(AuditEntry, {
				dialect,
				indexes: AuditIndexes,
			}),
			AuditContractDoc: drizzleTableOf(AuditContractDoc, { dialect }),
			AuditContractFolder: drizzleTableOf(AuditContractFolder, { dialect }),
		};
		for (const statement of statementsOf(db, tables, false)) {
			client.run(statement);
		}
		return drizzleProvider({ db, tables });
	});
});

/** Runs when `AFORA_POSTGRES_URL` names a server, in tables of its own. */
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	describe("on a Postgres server", () => {
		const client = new SQL(url, { max: 4 });
		const db = drizzlePostgres({ client });
		const names: string[] = [];
		afterAll(async () => {
			for (const name of names) await client.unsafe(`drop table "${name}"`);
			await client.close();
		});
		const named = (name: string) => {
			names.push(`${name}_${process.pid}_${names.length}`);
			return { dialect: "postgres" as const, name: names.at(-1) as string };
		};

		auditContract({ describe, it, expect }, async () => {
			const tables = {
				AuditEntry: drizzleTableOf(AuditEntry, {
					...named("audit"),
					indexes: AuditIndexes,
				}),
				AuditContractDoc: drizzleTableOf(AuditContractDoc, named("audit_doc")),
				AuditContractFolder: drizzleTableOf(
					AuditContractFolder,
					named("audit_folder"),
				),
			};
			for (const statement of statementsOf(db, tables, true)) {
				await client.unsafe(statement);
			}
			return drizzleProvider({ db, tables });
		});
	});
}
