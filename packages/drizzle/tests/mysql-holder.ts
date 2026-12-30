/*
 * A process that stops in the middle of a migration, holding its lock, until
 * it is killed (#681). Run by `mysql-migrate.test.ts` with the database.
 */
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import { mysqlDialect } from "../src/dialect/mysql";
import { drizzleProvider, drizzleTableOf } from "../src/index";

class Held extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ name: "Held" },
) {}

Object.assign(mysqlDialect, {
	applyDdl: async () => {
		process.stdout.write("held\n");
		await new Promise(() => {});
	},
});

const provider = drizzleProvider({
	db: drizzle(createPool({ uri: process.argv[2] as string })),
	tables: { Held: drizzleTableOf(Held, { dialect: "mysql" }) },
	migrations: "apply",
	createTables: true,
});
await applicationOf({
	name: "held",
	entities: { Held },
	repositories: {
		Helds: repositoryOf({ entity: Held, provider, actions: ["findMany"] }),
	},
}).migrate({ mode: "apply" });
