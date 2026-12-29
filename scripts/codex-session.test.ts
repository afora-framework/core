import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the session script stops clearly without codex (#463)", () => {
	// A PATH with nothing on it hides a codex of the machine, and keeps the
	// script from building anything if it did not stop.
	const empty = mkdtempSync(join(tmpdir(), "no-codex-"));
	try {
		const run = Bun.spawnSync(
			["/bin/bash", join(import.meta.dir, "codex-session.sh")],
			{ env: { PATH: empty } },
		);
		expect(run.exitCode).toBe(1);
		expect(run.stderr.toString()).toContain("codex is not installed");
	} finally {
		rmSync(empty, { recursive: true, force: true });
	}
});

const root = join(import.meta.dir, "..");
const script = join(import.meta.dir, "codex-session.sh");

test("a directory inside the repository is refused and not made (#463)", () => {
	// bun is found, and the script stops before it runs it.
	const bin = mkdtempSync(join(tmpdir(), "only-bun-"));
	const parent = join(root, `codex-test-${process.pid}`);
	try {
		symlinkSync(process.execPath, join(bin, "bun"));
		const run = Bun.spawnSync(
			["/bin/bash", script, "--prepare-only", join(parent, "project")],
			{ env: { PATH: `${bin}:/usr/bin:/bin` } },
		);
		expect(run.exitCode).toBe(1);
		expect(run.stderr.toString()).toContain("is inside the repository");
		expect(existsSync(parent)).toBe(false);
	} finally {
		rmSync(parent, { recursive: true, force: true });
		rmSync(bin, { recursive: true, force: true });
	}
});

test("packing runs no script of the checkout, so its git config is left alone (#463)", () => {
	const packs = readFileSync(script, "utf8")
		.split("\n")
		.filter((line) => line.includes("bun pm pack"));
	expect(packs.length).toBeGreaterThan(0);
	for (const line of packs) expect(line).toContain("--ignore-scripts");
});

test("the doc sends the sample brief, which has routes, to afora_from_contract (#463)", () => {
	const page = readFileSync(
		join(root, "docs/building-with-an-agent.md"),
		"utf8",
	);
	const codex = page.split("### With Codex")[1]?.split("### By hand")[0];
	expect(codex).toContain("afora_from_contract");
});
