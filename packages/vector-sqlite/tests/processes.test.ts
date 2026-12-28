import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { sqliteVectorStore } from "@afora/vector-sqlite";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

test("two processes write to one new file and nothing is lost (#398)", async () => {
	const path = join(temporaryFolder(), "vectors.db");
	const writers = ["one", "two"].map((name) =>
		Bun.spawn(["bun", join(import.meta.dir, "writer.ts"), path, name, "200"], {
			cwd: join(import.meta.dir, ".."),
			stderr: "pipe",
		}),
	);
	const results = await Promise.all(
		writers.map(async (writer) => ({
			err: await new Response(writer.stderr).text(),
			code: await writer.exited,
		})),
	);
	expect(results).toEqual([
		{ err: "", code: 0 },
		{ err: "", code: 0 },
	]);
	const store = sqliteVectorStore({ path });
	for (const writer of ["one", "two"]) {
		const hits = await store.search([1, 0, 0], {
			limit: 1000,
			filter: { writer },
		});
		expect(hits).toHaveLength(200);
	}
	store.close();
}, 60_000);
