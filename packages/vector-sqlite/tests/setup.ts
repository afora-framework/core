/**
 * Bun's own SQLite on macOS loads no extension: these tests use the one of
 * Homebrew there, chosen before any database is open in the process.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOMEBREW_SQLITE = [
	"/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
	"/usr/local/opt/sqlite/lib/libsqlite3.dylib",
].find((path) => existsSync(path));

if (process.platform === "darwin" && HOMEBREW_SQLITE) {
	try {
		Database.setCustomSQLite(HOMEBREW_SQLITE);
	} catch {
		// another test file of this process chose it
	}
}

const folders: string[] = [];

export function temporaryFolder(): string {
	const folder = mkdtempSync(join(tmpdir(), "afora-vector-"));
	folders.push(folder);
	return folder;
}

export function removeTemporaryFolders(): void {
	for (const folder of folders.splice(0)) {
		rmSync(folder, { recursive: true, force: true });
	}
}
