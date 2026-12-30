/**
 * `generate --out`, on the examples whose commands have `resources` of
 * formulas: a spec is expanded once, whichever flags are given.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const EXAMPLES = resolve(import.meta.dir, "../../../examples");

const directories: string[] = [];
afterAll(() =>
	Promise.all(
		directories.map((dir) => rm(dir, { recursive: true, force: true })),
	),
);

const filesOf = async (dir: string) => {
	const names = (await readdir(dir, { recursive: true }))
		.filter((name) => name.endsWith(".ts"))
		.sort();
	return Promise.all(
		names.map(async (name) => [name, await Bun.file(join(dir, name)).text()]),
	);
};

describe.each([
	["store", ["--stages", "--formulas"]],
	["chat", ["--stages", "--formulas", "--services"]],
])("generate --out on examples/%s", (example, flags) => {
	test("gives the files it gives without it, and --check passes on them (#893)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-out-"));
		directories.push(dir);
		await copyFile(
			join(EXAMPLES, example, "afora.json"),
			join(dir, "afora.json"),
		);
		const catalogs = flags.flatMap((flag) => [
			flag,
			join(EXAMPLES, example, "catalogs.ts"),
		]);
		const cli = (...args: string[]) =>
			run(dir, "bun", CLI, ...args, "afora.json", ...catalogs);

		const plain = await cli("generate");
		expect(plain.output).toContain("wrote src/domain/");
		expect(plain.code).toBe(0);

		const moved = await cli("generate", "--out", "other/domain");
		expect(moved.output).not.toContain("formula_conflict");
		expect(moved.code).toBe(0);
		expect(await filesOf(join(dir, "other/domain"))).toEqual(
			await filesOf(join(dir, "src/domain")),
		);

		const checked = await cli("generate", "--check", "--out", "other/domain");
		expect(checked.output).toContain("The generated files are up to date.");
		expect(checked.code).toBe(0);
	}, 60_000);
});
