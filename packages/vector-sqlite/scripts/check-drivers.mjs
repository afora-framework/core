/**
 * Which SQLite driver loads sqlite-vec on this runtime (#398). One probe per
 * run, since `setCustomSQLite` of Bun is global to the process:
 *
 *   bun scripts/check-drivers.mjs bun
 *   bun scripts/check-drivers.mjs bun-custom /opt/homebrew/opt/sqlite/lib/libsqlite3.dylib
 *   node scripts/check-drivers.mjs node
 *   node scripts/check-drivers.mjs better   (needs better-sqlite3 installed)
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sqliteVec = require("sqlite-vec");
const path = sqliteVec.getLoadablePath();
const runtime = globalThis.Bun
	? `bun ${globalThis.Bun.version}`
	: `node ${process.versions.node}`;

const probes = {
	bun: () => {
		const { Database } = require("bun:sqlite");
		const database = new Database(":memory:");
		database.loadExtension(path);
		return database;
	},
	"bun-custom": (library) => {
		const { Database } = require("bun:sqlite");
		Database.setCustomSQLite(library);
		return probes.bun();
	},
	node: () => {
		const { DatabaseSync } = require("node:sqlite");
		const database = new DatabaseSync(":memory:", { allowExtension: true });
		database.loadExtension(path);
		return database;
	},
	better: () => {
		const Database = require("better-sqlite3");
		const database = new Database(":memory:");
		sqliteVec.load(database);
		return database;
	},
};

const [name, library] = process.argv.slice(2);
const where = `${runtime} ${process.platform}-${process.arch} ${name}`;
if (!probes[name]) {
	console.error(`usage: check-drivers.mjs ${Object.keys(probes).join("|")}`);
	process.exit(2);
}
try {
	const row = probes[name](library)
		.prepare("select vec_version() as vec, sqlite_version() as sqlite")
		.get();
	console.log(`${where}: loads (vec ${row.vec}, SQLite ${row.sqlite})`);
} catch (error) {
	console.log(`${where}: does not load: ${error.message.split("\n")[0]}`);
	process.exit(1);
}
