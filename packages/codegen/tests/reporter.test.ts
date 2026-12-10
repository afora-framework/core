import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CodegenEvent, linesOf, main, printReporter } from "../src/main";
import { blogSpec } from "./fixtures";

const CLI = resolve(import.meta.dir, "../src/cli.ts");

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-reporter-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

/** Runs `main` in `dir` with a reporter that keeps the events. */
async function inProcess(dir: string, args: string[]) {
	const events: CodegenEvent[] = [];
	const before = process.cwd();
	process.chdir(dir);
	try {
		const code = await main(args, { reporter: (event) => events.push(event) });
		return { code, events };
	} finally {
		process.chdir(before);
	}
}

describe("main reports events (#319)", () => {
	test("the lines of the events a reporter gets are the output of afora-codegen, byte for byte (#319)", async () => {
		const base = await temp();
		await writeFile(join(base, "afora.json"), JSON.stringify(blogSpec));
		await writeFile(
			join(base, "bad.json"),
			JSON.stringify({
				version: 1,
				entities: { X: { fields: { a: "nope" } } },
			}),
		);
		const a = await temp();
		const b = await temp();
		await cp(base, a, { recursive: true });
		await cp(base, b, { recursive: true });
		for (const args of [
			["check"],
			["check", "bad.json"],
			["check", "missing.json"],
			["generate", "--check"],
			["generate"],
			["generate"],
			["generate", "--check"],
			["diagram"],
			["validators", "--out", "web/validators"],
			["frobnicate"],
		]) {
			const proc = Bun.spawn(["bun", CLI, ...args], {
				cwd: b,
				stdout: "pipe",
				stderr: "pipe",
			});
			const [stdout, stderr] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			const code = await proc.exited;
			const run = await inProcess(a, args);
			let out = "";
			let err = "";
			for (const line of run.events.flatMap(linesOf)) {
				const text = line.raw ? line.text : `${line.text}\n`;
				if (line.stream === "err") err += text;
				else out += text;
			}
			const normal = (text: string, dir: string) =>
				text
					.split(dir)
					.join("<dir>")
					.split(dir.replace("/private", ""))
					.join("<dir>");
			expect({
				args,
				code: run.code,
				out: normal(out, a),
				err: normal(err, a),
			}).toEqual({
				args,
				code,
				out: normal(stdout, b),
				err: normal(stderr, b),
			});
		}
	}, 60_000);

	test("check and generate report the spec, the problems and each file with its status (#319)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), JSON.stringify(blogSpec));
		const first = await inProcess(dir, ["generate"]);
		expect(first.events[0]).toMatchObject({
			kind: "loaded",
			command: "generate",
		});
		const files = first.events.filter((event) => event.kind === "file");
		expect(files.length).toBeGreaterThan(0);
		expect(files.every((event) => event.status === "wrote")).toBe(true);
		const again = await inProcess(dir, ["generate"]);
		expect(
			again.events
				.filter((event) => event.kind === "file")
				.every((event) => event.status === "unchanged"),
		).toBe(true);
		const valid = await inProcess(dir, ["check"]);
		expect(valid.events.map((event) => event.kind)).toEqual([
			"loaded",
			"valid",
		]);
		expect(typeof printReporter).toBe("function");
	});
});
