import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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
