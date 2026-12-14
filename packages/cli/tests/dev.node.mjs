/**
 * `afora dev` on Node: the built binary (`bun run build` in packages/cli
 * first) in a temporary project, stopped with SIGINT as Ctrl-C does.
 * Run with `node --test tests/dev.node.mjs` (`bun run test:dev:node`); CI
 * runs it on Node 22. tests/dev.test.ts has every case on Bun.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../dist/bin.js", import.meta.url));

const dirs = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const spec = (fields, more = {}) =>
	`${JSON.stringify({ version: 1, name: "demo", output: { dir: "src/domain" }, entities: { Note: { fields } }, ...more })}\n`;

const CHILD = `import { appendFileSync } from "node:fs";
appendFileSync("log.txt", \`start \${process.pid}\\n\`);
if (process.env.IGNORE_TERM) process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(check, ms = 8000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return;
		await sleep(25);
	}
	throw new Error(`timed out waiting: ${check}`);
}

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const pidsOf = (dir) => {
	let text = "";
	try {
		text = readFileSync(join(dir, "log.txt"), "utf8");
	} catch {}
	return text
		.split("\n")
		.filter((line) => line.startsWith("start "))
		.map((line) => Number(line.slice(6)));
};

/** Starts the binary in a new project; what it printed, and how to stop it. */
async function project(command) {
	const dir = mkdtempSync(join(tmpdir(), "afora-dev-node-"));
	dirs.push(dir);
	writeFileSync(join(dir, "afora.json"), spec({ title: "text" }));
	writeFileSync(join(dir, "child.mjs"), CHILD);
	const proc = spawn(
		process.execPath,
		[BIN, "dev", "--plain", "--run", command],
		{ cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
	);
	const out = { stdout: "", stderr: "" };
	proc.stdout.on("data", (chunk) => {
		out.stdout += chunk;
	});
	proc.stderr.on("data", (chunk) => {
		out.stderr += chunk;
	});
	const exited = new Promise((done) => proc.once("exit", (code) => done(code)));
	await until(() => out.stdout.includes("watching "));
	await until(() => pidsOf(dir).length === 1);
	return {
		dir,
		out,
		stop: async () => {
			proc.kill("SIGINT");
			return exited;
		},
	};
}

test("on Node: a valid edit restarts once, an invalid one writes nothing and keeps the command, Ctrl-C exits 0 and leaves no process (#328)", async () => {
	const { dir, out, stop } = await project(`"${process.execPath}" child.mjs`);
	writeFileSync(join(dir, "afora.json"), spec({ title: "text", body: "text" }));
	await until(() => out.stdout.includes("restarted "));
	await until(() => pidsOf(dir).length === 2);
	const [first, second] = pidsOf(dir);
	assert.equal(alive(first), false);
	assert.match(
		readFileSync(join(dir, "src/domain/entities.ts"), "utf8"),
		/body/,
	);

	const before = statSync(join(dir, "src/domain/entities.ts")).mtimeMs;
	writeFileSync(join(dir, "afora.json"), spec({ title: "nope" }));
	await until(() => out.stderr.includes("invalid (1 problem)"));
	await sleep(200);
	assert.equal(statSync(join(dir, "src/domain/entities.ts")).mtimeMs, before);
	assert.equal(alive(second), true);
	assert.equal(out.stdout.split("restarted ").length - 1, 1);

	assert.equal(await stop(), 0);
	assert.equal(alive(second), false);
});

test("on Node: a command that ignores SIGTERM is killed after the grace period (#328)", async () => {
	const { dir, out, stop } = await project(
		`IGNORE_TERM=1 "${process.execPath}" child.mjs`,
	);
	const [first] = pidsOf(dir);
	const changedAt = Date.now();
	writeFileSync(join(dir, "afora.json"), spec({ title: "text", body: "text" }));
	await until(() => out.stdout.includes("restarted "), 15000);
	assert.ok(Date.now() - changedAt >= 5000, "killed before the grace period");
	assert.equal(alive(first), false);
	await until(() => pidsOf(dir).length === 2);
	const [, second] = pidsOf(dir);
	assert.equal(await stop(), 0);
	assert.equal(alive(second), false);
});
