import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import {
	AuditIndexes,
	auditContract,
	auditContractEntities,
	auditEntriesOf,
} from "@afora/core/experimental";
import { SQL } from "bun";
import { entityKind } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";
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

for (const kind of ["SQLiteD1Session", "PrismaSQLiteSession"])
	test(`a driver that runs no transaction stores the entry after the change (${kind}) (#367)`, async () => {
		const client = new Database(":memory:");
		const db = drizzleProxy(async (query, params, method) => {
			if (/^(begin|savepoint)/i.test(query)) throw new Error("not allowed");
			const rows = client.prepare(query).values(...(params as never[]));
			return { rows: (method === "get" ? rows[0] : rows) as never };
		});
		// The session of each differs by this name.
		const { session } = db as unknown as { session: object };
		const Session = class extends (session.constructor as new () => object) {
			static readonly [entityKind] = kind;
		};
		Object.setPrototypeOf(session, Session.prototype);
		const dialect = "sqlite" as const;
		class Card extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ name: "Card", change: ["title"] },
		) {}
		const tables = {
			AuditEntry: drizzleTableOf(AuditEntry, { dialect }),
			Card: drizzleTableOf(Card, { dialect }),
		};
		for (const statement of statementsOf(db, tables, false)) {
			client.run(statement);
		}
		const provider = drizzleProvider({ db, tables });
		expect(provider.capabilities).toMatchObject({ locks: false, many: false });
		const Cards = repositoryOf({
			entity: Card,
			actions: ["create", "patch"],
			audit: true,
		});
		const AuditEntries = auditEntriesOf();
		const { repositories } = applicationOf({
			name: "cards",
			entities: { Card, AuditEntry },
			repositories: { Cards, AuditEntries },
			provider,
			audit: { repository: AuditEntries },
		});
		const { id } = await repositories.Cards.create({ title: "a" });
		await repositories.Cards.patch(id, { title: "b" });
		const entries = await repositories.AuditEntries.findMany({});
		expect(entries.map(({ previous }) => previous).sort()).toEqual([
			"held",
			"read",
		]);
	});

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
