import { expect, test } from "bun:test";
import { join } from "node:path";
import { DEFAULT_REVISION } from "../src/files";

const workflow = await Bun.file(
	join(import.meta.dir, "../../../.github/workflows/ci.yml"),
).text();
const job = workflow
	.split(/\n {2}(?=[\w-]+:\n)/)
	.find((part) => part.startsWith("embed-model:")) as string;

test("a job of its own runs the kit with the model cached by its revision (#398)", () => {
	expect(job).toContain(`${DEFAULT_REVISION}`);
	expect(job).toContain("actions/cache@");
	expect(job).toContain("tests/model.test.ts");
	// its name says that it may not run the kit, and it says so when it does not
	expect(job).toMatch(/name: .*kit skipped.*download/);
	expect(job).toContain("::warning");
	expect(job).toContain("could not be downloaded");
});
