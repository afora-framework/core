import { afterAll, describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { cp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { manifestProblems } from "./dump";

const here = import.meta.dirname;
const root = join(here, "../..");
const fixtures = join(here, "fixtures");
const scratch = join(here, `.tmp-${process.pid}`);
const versions = readdirSync(fixtures);

afterAll(() => rm(scratch, { recursive: true, force: true }));

const run = (script: string) => {
	const { exitCode, stderr } = Bun.spawnSync([process.execPath, script], {
		cwd: join(script, ".."),
	});
	return { exitCode, stderr: stderr.toString() };
};

describe("fixtures of published versions", () => {
	it("a published fixture matches its manifest (#696)", async () => {
		expect(versions).toContain("27.0.0");
		expect(versions).toContain("27.1.0-rc.4");
		for (const version of versions)
			expect(manifestProblems(join(fixtures, version))).toEqual([]);

		// The control: one byte, one file more and one less, in a copy.
		const copy = join(scratch, "copy");
		await cp(join(fixtures, "27.0.0"), copy, { recursive: true });
		const held = await Bun.file(join(copy, "held.json")).text();
		await writeFile(join(copy, "held.json"), held.replace("Ana", "Ann"));
		await rm(join(copy, "sqlite.json"));
		await writeFile(join(copy, "extra.json"), "{}");
		expect(manifestProblems(copy).sort()).toEqual([
			"extra.json: not in the manifest",
			"held.json: changed",
			"sqlite.json: missing",
		]);
	});

	it("the recorder refuses an existing version (#696)", () => {
		for (const version of versions) {
			const { exitCode, stderr } = run(
				join(here, "recorders", version, "record.ts"),
			);
			expect(exitCode).toBe(1);
			expect(stderr).toContain("already exist");
		}
	});

	it("the recorder refuses the source of the repository (#696)", async () => {
		// A copy with no fixtures beside it, inside the repository.
		const recorder = join(scratch, "recorders", "27.0.0");
		await mkdir(recorder, { recursive: true });
		await cp(join(here, "dump.ts"), join(scratch, "dump.ts"));
		for (const file of ["record.ts", "package.json", "tsconfig.json"])
			await cp(join(here, "recorders", "27.0.0", file), join(recorder, file));

		// Nothing installed: `@afora/core` resolves to this repository.
		const bare = run(join(recorder, "record.ts"));
		expect(bare.exitCode).toBe(1);
		expect(bare.stderr).toContain("record refused: @afora/core");

		// Installed, but as a link to the source.
		await mkdir(join(recorder, "node_modules/@afora"), { recursive: true });
		await symlink(root, join(recorder, "node_modules/@afora/core"));
		const linked = run(join(recorder, "record.ts"));
		expect(linked.exitCode).toBe(1);
		expect(linked.stderr).toMatch(/record refused: @afora\/core resolves to/);
		expect(await Bun.file(join(scratch, "fixtures")).exists()).toBe(false);
	});
});
