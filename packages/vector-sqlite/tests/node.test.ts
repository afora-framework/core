import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PACKAGE = join(import.meta.dir, "..");
const folders: string[] = [];
afterAll(() => {
	for (const folder of folders)
		rmSync(folder, { recursive: true, force: true });
});

/** The entry and what it imports of the repository as one file Node runs. */
async function bundled(entry: string, parent: string): Promise<string> {
	mkdirSync(parent, { recursive: true });
	const outdir = mkdtempSync(join(parent, "node-"));
	folders.push(outdir);
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, entry)],
		outdir,
		target: "node",
		naming: "bundle.mjs",
		external: ["sqlite-vec"],
		tsconfig: join(PACKAGE, "tsconfig.json"),
	});
	expect(built.success).toBe(true);
	return join(outdir, "bundle.mjs");
}

const node = async (args: string[]) => {
	const child = Bun.spawn(["node", ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { code: await child.exited, out: out + err };
};

test("passes vectorStoreContract on Node (#398)", async () => {
	// under the package, so that Node finds sqlite-vec
	const script = await bundled(
		"node-contract.ts",
		join(PACKAGE, "node_modules", ".cache"),
	);
	const { code, out } = await node(["--test", script]);
	expect(out).toMatch(/fail 0/);
	expect(out).toMatch(/pass [1-9]\d/);
	expect(code).toBe(0);
}, 60_000);

test("says how to install sqlite-vec when it is not there (#398)", async () => {
	// outside the repository, where no sqlite-vec is found
	const script = await bundled("node-contract.ts", tmpdir());
	const { code, out } = await node(["--test", script]);
	expect(code).not.toBe(0);
	expect(out).toContain("bun add sqlite-vec");
}, 60_000);
