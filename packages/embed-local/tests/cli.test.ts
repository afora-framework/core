import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { removeTemporaryFolders, temporaryFolder } from "./hub";

afterAll(removeTemporaryFolders);

const run = async (...args: string[]) => {
	const child = Bun.spawn(
		["bun", join(import.meta.dir, "..", "src", "bin.ts"), ...args],
		{
			cwd: join(import.meta.dir, ".."),
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { code: await child.exited, out, err };
};

test("afora-embed-local says how it is used, and asks nothing (#398)", async () => {
	for (const args of [[], ["nothing"], ["download", "--what"]]) {
		const { code, err } = await run(...args);
		expect(code).toBe(2);
		expect(err).toContain("afora-embed-local download");
	}
});

test("afora-embed-local answers a wrong model with the reason (#398)", async () => {
	const { code, err } = await run(
		"download",
		"--model",
		"acme/tiny",
		"--cache-dir",
		temporaryFolder(),
	);
	expect(code).toBe(1);
	expect(err).toContain("revision");
});
