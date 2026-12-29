/**
 * How long a filtered search takes as the rows grow (#398), with vectors of
 * 384 numbers. Run it after `bun run build`, on Node or Bun:
 *
 *   node scripts/measure.mjs [rows ...]
 */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqliteVectorStore } from "../dist/index.js";

if (globalThis.Bun && process.platform === "darwin") {
	const { Database } = await import("bun:sqlite");
	Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib");
}

const DIMENSIONS = 384;
const SEARCHES = 15;
const sizes = process.argv.slice(2).map(Number);
let seed = 1;
const random = () => {
	seed = (seed * 48271) % 2147483647;
	return seed / 2147483647 - 0.5;
};
const vector = () => Array.from({ length: DIMENSIONS }, random);

for (const rows of sizes.length ? sizes : [1000, 10_000, 50_000, 100_000]) {
	const folder = mkdtempSync(join(tmpdir(), "afora-measure-"));
	const path = join(folder, "vectors.db");
	const store = sqliteVectorStore({ path });
	await store.claim({ embedder: "measure", dimensions: DIMENSIONS });
	for (let from = 0; from < rows; from += 1000) {
		await store.upsert(
			Array.from({ length: Math.min(1000, rows - from) }, (_, at) => ({
				id: `row-${from + at}`,
				vector: vector(),
				metadata: {
					half: (from + at) % 2 === 0 ? "even" : "odd",
					hundredth: (from + at) % 100 === 0,
				},
			})),
		);
	}
	const line = [`${rows} rows`, `${Math.round(statSync(path).size / 1e6)} MB`];
	for (const [label, filter] of [
		["no filter", undefined],
		["half pass", { half: "even" }],
		["1% pass", { hundredth: true }],
	]) {
		const times = [];
		for (let at = 0; at < SEARCHES; at++) {
			const query = vector();
			const start = performance.now();
			await store.search(query, { limit: 10, filter });
			times.push(performance.now() - start);
		}
		times.sort((a, b) => a - b);
		line.push(`${label} ${times[Math.floor(SEARCHES / 2)].toFixed(1)} ms`);
	}
	console.log(line.join(" | "));
	store.close();
	rmSync(folder, { recursive: true, force: true });
}
