import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { removeTemporaryFolders, temporaryFolder } from "./hub";

afterAll(removeTemporaryFolders);

const PACKAGE = join(import.meta.dir, "..");
// the model job links the package in: there is nothing missing to report there
const installed = existsSync(
	join(PACKAGE, "node_modules", "@huggingface", "transformers"),
);

test.skipIf(installed)(
	"says how to install Transformers.js when it is not there (#398)",
	async () => {
		const child = Bun.spawn(
			["bun", join(import.meta.dir, "no-runtime.ts"), temporaryFolder()],
			{ cwd: PACKAGE, stdout: "pipe" },
		);
		const out = await new Response(child.stdout).text();
		expect(out).toContain("bun add @huggingface/transformers");
		expect(await child.exited).toBe(0);
	},
);
