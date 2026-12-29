import { describe, expect, test } from "bun:test";
import * as http from "../src/index";
import { lambdaQueueHandler } from "../src/queue";

const manifest = await Bun.file(`${import.meta.dir}/../package.json`).json();

describe("the entries of @afora/lambda", () => {
	test("the queue handler has an entry of its own, and `.` does not export it (#680)", () => {
		expect(lambdaQueueHandler).toBeFunction();
		expect(Object.keys(http)).not.toContain("lambdaQueueHandler");
		expect(manifest.exports["./queue"]).toEqual({
			types: "./dist/queue.d.ts",
			import: "./dist/queue.js",
			default: "./dist/queue.js",
		});
		// The build writes what the export names.
		expect(manifest.scripts.build).toContain("./src/queue.ts");
	});
});
