/**
 * Run inside the image, by scripts/deploy.ts.
 *
 *   bun scripts/schema.ts lock       the lock of the schema of this version
 *   bun scripts/schema.ts diff       the changes from LOCK to it; with no
 *                                    LOCK, what the database holds and it lacks
 *   bun scripts/schema.ts migrate    checks, then applies, from LOCK when set
 */
import {
	diffSchemas,
	type SchemaLock,
	schemaLockOf,
} from "@afora/core/adapters";
import { SQL } from "bun";
import { getTableConfig } from "drizzle-orm/pg-core";
import { App } from "../src/domain";
import "../src/register.ts";
import { tablesFor } from "../src/schema.ts";

/**
 * The columns of the database that no key of this version declares, as
 * removals. With no lock of a version that ran, this is what tells that a
 * deploy would leave stored data behind. Postgres only.
 */
async function unknownColumns() {
	const url = process.env.MEMBERSHIPS_DB ?? "";
	if (!/^postgres(ql)?:/i.test(url)) return [];
	const sql = new SQL(url, { max: 1 });
	try {
		const found = [];
		for (const table of Object.values(tablesFor("postgres"))) {
			const { name, columns: declaredColumns } = getTableConfig(table);
			const declared = new Set(declaredColumns.map((column) => column.name));
			const columns: { column_name: string }[] = await sql`
				select column_name from information_schema.columns
				where table_schema = 'public' and table_name = ${name}`;
			for (const { column_name: key } of columns) {
				if (!declared.has(key)) {
					found.push({ entity: name, key, change: "removed" });
				}
			}
		}
		return found;
	} finally {
		await sql.end();
	}
}

const [command] = process.argv.slice(2);
const lock = process.env.LOCK
	? (JSON.parse(process.env.LOCK) as SchemaLock)
	: undefined;

if (command === "lock") {
	console.log(JSON.stringify(schemaLockOf(App.describe())));
} else if (command === "diff") {
	console.log(
		JSON.stringify(
			lock
				? diffSchemas(lock, schemaLockOf(App.describe()))
				: await unknownColumns(),
		),
	);
} else if (command === "migrate") {
	const app = await App.start();
	try {
		// The check reads rows, so it follows the apply that adds their columns.
		await app.migrate({ mode: "apply", ...(lock && { lock }) });
		const { entities } = await app.migrate({ mode: "check" });
		const invalid = Object.entries(entities).filter(
			([, report]) => report.invalid.length > 0,
		);
		if (invalid.length > 0) {
			throw new Error(
				`Rows the entities reject: ${invalid.map(([name]) => name).join(", ")}.`,
			);
		}
	} finally {
		await app.stop();
	}
} else {
	throw new Error("lock, diff or migrate.");
}
