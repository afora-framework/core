import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
	readFileSync(join(import.meta.dir, path), "utf8");

test("the example of the README runs, and finds what it says (#395)", async () => {
	const example = read("readme-example.ts");
	expect(read("../README.md")).toContain(`\`\`\`ts\n${example}\`\`\``);
	expect(read("../../../docs/rag.md")).toContain(`\`\`\`ts\n${example}\`\`\``);
	const log = spyOn(console, "log").mockImplementation(() => {});
	try {
		await import("./readme-example");
		expect(log.mock.calls).toEqual([["Password"]]);
	} finally {
		log.mockRestore();
	}
});
