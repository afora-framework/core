/**
 * Run inside the image, by scripts/deploy.ts.
 *
 *   bun scripts/schema.ts lock       the lock of the schema of this version
 *   bun scripts/schema.ts diff       the changes from LOCK to it
 *   bun scripts/schema.ts migrate    checks, then applies, from LOCK when set
 */
import {
	diffSchemas,
	type SchemaLock,
	schemaLockOf,
} from "@afora/core/adapters";
import { App } from "../src/domain";
import "../src/register.ts";

const [command] = process.argv.slice(2);
const lock = process.env.LOCK
	? (JSON.parse(process.env.LOCK) as SchemaLock)
	: undefined;

if (command === "lock") {
	console.log(JSON.stringify(schemaLockOf(App.describe())));
} else if (command === "diff" && lock) {
	console.log(JSON.stringify(diffSchemas(lock, schemaLockOf(App.describe()))));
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
	throw new Error("lock, diff (with LOCK) or migrate.");
}
