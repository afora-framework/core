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
	expect(job).toContain("tests/model.test.ts");
});

test("a failed download fails the job, and only a checked model is cached (#398)", () => {
	// the action that saves whatever a job that ends well holds
	expect(job).not.toContain("actions/cache@");
	expect(job).not.toContain("continue-on-error");
	expect(job).not.toContain("kit skipped");
	const [restore, download, save] = [
		"actions/cache/restore@",
		"src/bin.ts download",
		"actions/cache/save@",
	].map((part) => job.indexOf(part)) as [number, number, number];
	// saved after the step that checks the hashes, which stops the job if it fails
	expect(restore).toBeGreaterThan(0);
	expect(download).toBeGreaterThan(restore);
	expect(save).toBeGreaterThan(download);
	expect(job).toContain("steps.cache.outputs.cache-hit != 'true'");
});
