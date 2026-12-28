import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `sharp` is a native module: what holds on Bun is checked on Node too.
test("sharpImageProcessor passes the contract on Node (#678)", async () => {
	const root = join(import.meta.dir, "..");
	// Inside the package, from where `sharp` is found.
	const directory = await mkdtemp(join(root, ".node-test-"));
	try {
		const built = await Bun.build({
			entrypoints: [join(import.meta.dir, "sharp-node.entry.ts")],
			outdir: directory,
			naming: "test.mjs",
			target: "node",
			external: ["sharp"],
		});
		expect(built.success).toBe(true);
		const child = Bun.spawn(
			["node", "--test-reporter=tap", join(directory, "test.mjs")],
			{
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const output = await new Response(child.stdout).text();
		expect({ code: await child.exited, output }).toMatchObject({ code: 0 });
		expect(output).toContain("# pass 6");
		// Loaded when an image is processed, not when the module is.
		const text = await Bun.file(join(directory, "test.mjs")).text();
		expect(text).not.toMatch(/from\s*"sharp"/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("without sharp, the first image says it is needed (#678)", async () => {
	// Outside the workspace, from where no `sharp` is found.
	const directory = await mkdtemp(join(tmpdir(), "afora-no-sharp-"));
	try {
		const built = await Bun.build({
			entrypoints: [join(import.meta.dir, "../src/images/sharp.ts")],
			outdir: directory,
			naming: "sharp.mjs",
			target: "node",
			external: ["sharp"],
		});
		expect(built.success).toBe(true);
		await Bun.write(
			join(directory, "run.mjs"),
			`import { sharpImageProcessor } from "./sharp.mjs";
const processor = sharpImageProcessor();
await processor.process(new Uint8Array(1), { width: 1, fit: "inside", format: "png", maxPixels: 1 })
	.catch((error) => console.log(error.message));`,
		);
		const child = Bun.spawn(["node", join(directory, "run.mjs")], {
			stdout: "pipe",
		});
		expect(await new Response(child.stdout).text()).toContain(
			'the package "sharp": install it',
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);
