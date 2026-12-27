/**
 * `afora dev` on a temporary project: the spec is edited while it runs,
 * and what it printed, what it wrote and the processes of `--run` are
 * read back. tests/dev.node.mjs runs the main cases on Node 22.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dev } from "../src/dev";
import type { Io } from "../src/io";
import { run } from "../src/run";
import { sessionOf } from "../src/ui/session";

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-dev-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

function memoryIo(cwd: string): Io & { stdout: string; stderr: string } {
	const io = {
		stdout: "",
		stderr: "",
		out: (text: string) => {
			io.stdout += text;
		},
		err: (text: string) => {
			io.stderr += text;
		},
		env: {},
		isTTY: false,
		cwd,
	};
	return io;
}

const spec = (fields: Record<string, unknown>, more: object = {}) =>
	`${JSON.stringify({ version: 1, name: "demo", output: { dir: "src/domain" }, entities: { Note: { fields } }, ...more }, null, "\t")}\n`;

/** A command that writes `start <pid>` to log.txt and runs until stopped; with IGNORE_TERM it ignores SIGTERM. */
const CHILD = `import { appendFileSync } from "node:fs";
appendFileSync("log.txt", \`start \${process.pid}\\n\`);
if (process.env.IGNORE_TERM) process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`;

/** Waits until `check` holds, or fails after `ms`. */
async function until(check: () => boolean | Promise<boolean>, ms = 5000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await Bun.sleep(20);
	}
	throw new Error(`timed out waiting: ${check.toString()}`);
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const pidsOf = async (dir: string) =>
	(await readFile(join(dir, "log.txt"), "utf8").catch(() => ""))
		.split("\n")
		.filter((line) => line.startsWith("start "))
		.map((line) => Number(line.slice(6)));

const count = (text: string, part: string) => text.split(part).length - 1;

/** Starts `afora dev` in `dir` with `args`; `stop()` ends it and gives the exit code. */
async function start(
	dir: string,
	args: readonly string[] = [],
	options: { readonly graceMs?: number; readonly debounceMs?: number } = {},
) {
	const io = memoryIo(dir);
	const controller = new AbortController();
	const done = dev(sessionOf(io), ["dev", ...args], {
		signal: controller.signal,
		handleSignals: false,
		debounceMs: options.debounceMs ?? 60,
		graceMs: options.graceMs ?? 3000,
	});
	await until(() => io.stdout.includes("watching "));
	return {
		io,
		stop: async () => {
			controller.abort();
			return done;
		},
	};
}

const RUN = ["--run", `"${process.execPath}" child.mjs`];

describe("afora dev (#328)", () => {
	test("a valid edit writes the generated files and restarts the command once; an invalid one prints the issues, writes nothing and keeps it running (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await writeFile(join(dir, "child.mjs"), CHILD);
		const { io, stop } = await start(dir, RUN);
		expect(io.stdout).toContain("wrote src/domain/entities.ts");
		await until(async () => (await pidsOf(dir)).length === 1);

		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text", body: "text" }),
		);
		await until(() => io.stdout.includes("restarted "));
		await until(async () => (await pidsOf(dir)).length === 2);
		expect(
			await readFile(join(dir, "src/domain/entities.ts"), "utf8"),
		).toContain("body");
		const [first, second] = (await pidsOf(dir)) as [number, number];
		expect(alive(first)).toBe(false);
		expect(alive(second)).toBe(true);

		const before = await stat(join(dir, "src/domain/entities.ts"));
		const written = await readFile(join(dir, "src/domain/entities.ts"), "utf8");
		await writeFile(join(dir, "afora.json"), spec({ title: "nope" }));
		await until(() => io.stderr.includes("invalid (1 problem)"));
		expect(io.stderr).toContain(
			"entities.Note.fields.title.type: [unknown_type]",
		);
		await Bun.sleep(200);
		expect(await readFile(join(dir, "src/domain/entities.ts"), "utf8")).toBe(
			written,
		);
		expect((await stat(join(dir, "src/domain/entities.ts"))).mtimeMs).toBe(
			before.mtimeMs,
		);
		expect(await pidsOf(dir)).toEqual([first, second]);
		expect(alive(second)).toBe(true);
		expect(count(io.stdout, "restarted ")).toBe(1);

		expect(await stop()).toBe(0);
		expect(alive(second)).toBe(false);
	}, 30_000);

	test("--trace prints the requests of an application that has no trace, and needs --run (#490)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		const core = join(import.meta.dir, "../../../src/index.ts");
		await writeFile(
			join(dir, "child.mjs"),
			`import { applicationOf, blueprintOf, commandOf, memoryTracer, useCaseOf } from ${JSON.stringify(core)};
const Empty = blueprintOf(() => ({}));
class Ping extends useCaseOf({ name: "Ping", blueprint: Empty, response: Empty }) {
	async execute() { return {}; }
}
const Pings = commandOf({ name: "Pings", useCases: { ping: Ping } });
const settings = { name: "pings", useCases: { Ping }, commands: { Pings } };
await applicationOf(settings).commands.Pings.run("ping", {});
await applicationOf({ ...settings, trace: memoryTracer() }).commands.Pings.run("ping", {});
`,
		);
		for (const [flags, printed] of [
			["--trace", 1],
			["", 0],
		] as const) {
			const { io, stop } = await start(dir, [
				"--run",
				`"${process.execPath}" child.mjs 2> trace.txt`,
				...(flags ? [flags] : []),
			]);
			await until(() => io.stderr.includes("exited code 0"));
			await stop();
			const text = await readFile(join(dir, "trace.txt"), "utf8");
			expect(count(text, "command Pings.ping")).toBe(printed);
			expect(count(text, "└─ use-case Ping")).toBe(printed);
		}
		expect(await dev(sessionOf(memoryIo(dir)), ["dev", "--trace"])).toBe(2);
	}, 30_000);

	test("nothing changed on disk: no restart (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await writeFile(join(dir, "child.mjs"), CHILD);
		const { io, stop } = await start(dir, RUN);
		await until(async () => (await pidsOf(dir)).length === 1);
		// The same spec, written again with other spacing.
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify(JSON.parse(spec({ title: "text" }))),
		);
		await until(() => count(io.stdout, "Everything is up to date.") === 1);
		await Bun.sleep(200);
		expect(io.stdout).not.toContain("restarted");
		expect((await pidsOf(dir)).length).toBe(1);
		await stop();
	}, 30_000);

	test("the warnings and notes are told when they change, not on every save (#466)", async () => {
		const open = (more: object = {}, access?: object) =>
			`${JSON.stringify({
				version: 1,
				name: "demo",
				output: { dir: "src/domain" },
				provider: "inMemory",
				entities: { Note: { fields: { title: "text" } } },
				repositories: { Notes: { entity: "Note" } },
				useCases: {
					Wipe: { generic: "delete", repository: "Notes", ...access },
				},
				outputs: { Api: { pipe: [] } },
				...more,
			})}\n`;
		const dir = await temp();
		const file = join(dir, "afora.json");
		await writeFile(file, open());
		const { io, stop } = await start(dir);
		const line = "warning outputs.Api: [served_without_access]";
		expect(count(io.stderr, line)).toBe(1);
		// Saved with another change: what was told still holds, and is not repeated.
		await writeFile(
			file,
			open({ exceptions: { Gone: { layer: "use-case" } } }),
		);
		await until(() => count(io.stdout, "changed afora.json") === 1);
		await until(() => io.stdout.includes("wrote src/domain/exceptions.ts"));
		expect(count(io.stderr, line)).toBe(1);
		await writeFile(file, open({}, { access: { public: true } }));
		await until(() => count(io.stdout, "changed afora.json") === 2);
		await until(() => io.stdout.includes("removed src/domain/exceptions.ts"));
		// It comes back with the change that brings it back.
		await writeFile(file, open());
		await until(() => count(io.stderr, line) === 2);
		await stop();
	}, 30_000);

	test("a warning is an event of --json (#466)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				entities: { Note: { fields: { title: "text" } } },
				repositories: { Notes: { entity: "Note" } },
				useCases: { Wipe: { generic: "delete", repository: "Notes" } },
				outputs: { Api: { pipe: [] } },
			}),
		);
		const io = memoryIo(dir);
		const controller = new AbortController();
		const session = sessionOf(io);
		const done = dev(
			{ ...session, display: { ...session.display, mode: "json" } },
			["dev"],
			{ signal: controller.signal, handleSignals: false },
		);
		await until(() => io.stdout.includes('"watching"'));
		controller.abort();
		expect(await done).toBe(0);
		const events = io.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(events.filter(({ event }) => event === "warning")).toEqual([
			{
				event: "warning",
				issue: expect.objectContaining({
					code: "served_without_access",
					path: ["outputs", "Api"],
				}),
			},
		]);
	}, 30_000);

	test("a burst of writes inside the debounce window, and a temporary file renamed over the spec, give one generate (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		const { io, stop } = await start(dir, [], { debounceMs: 300 });
		for (let i = 0; i < 5; i++) {
			await writeFile(
				join(dir, "afora.json"),
				spec({ title: "text", [`f${i}`]: "text" }),
			);
			await Bun.sleep(20);
		}
		await until(() => io.stdout.includes("changed afora.json"));
		await Bun.sleep(500);
		expect(count(io.stdout, "changed afora.json")).toBe(1);
		expect(
			await readFile(join(dir, "src/domain/entities.ts"), "utf8"),
		).toContain("f4");

		// What an editor does: write a temporary file, rename it over the spec.
		await writeFile(
			join(dir, ".afora.json.tmp"),
			spec({ title: "text", saved: "text" }),
		);
		await rename(join(dir, ".afora.json.tmp"), join(dir, "afora.json"));
		await until(() => count(io.stdout, "changed afora.json") === 2);
		await until(async () =>
			(await readFile(join(dir, "src/domain/entities.ts"), "utf8")).includes(
				"saved",
			),
		);
		await Bun.sleep(400);
		expect(count(io.stdout, "changed afora.json")).toBe(2);
		await stop();
	}, 30_000);

	test("a change to a spec it extends triggers a generate (#328)", async () => {
		const dir = await temp();
		await mkdir(join(dir, "specs"));
		await writeFile(
			join(dir, "specs/base.json"),
			`${JSON.stringify({ version: 1, name: "base", output: { dir: "../src/base" }, entities: { Tag: { fields: { label: "text" } } } })}\n`,
		);
		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text" }, { extends: ["./specs/base.json"] }),
		);
		const { io, stop } = await start(dir);
		expect(io.stdout).toContain("specs/base.json");
		await writeFile(
			join(dir, "specs/base.json"),
			`${JSON.stringify({ version: 1, name: "base", output: { dir: "../src/base" }, entities: { Tag: { fields: { label: "text", color: "text" } } } })}\n`,
		);
		await until(() => io.stdout.includes("changed specs/base.json"));
		// The round ran: the spec and what it extends were loaded and validated again.
		await until(() => io.stdout.includes("Everything is up to date."));
		// A spec it extends that cannot be read is told, and nothing is written.
		await writeFile(join(dir, "specs/base.json"), "{ not json");
		await until(() => count(io.stdout, "changed specs/base.json") === 2);
		await until(() => io.stderr.includes("invalid (1 problem)"));
		await stop();
	}, 30_000);

	test("a spec whose output would overwrite a file without the banner is refused, and the command is not restarted (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await writeFile(join(dir, "child.mjs"), CHILD);
		const { io, stop } = await start(dir, RUN);
		await until(async () => (await pidsOf(dir)).length === 1);
		await mkdir(join(dir, "src/hand"), { recursive: true });
		await writeFile(
			join(dir, "src/hand/entities.ts"),
			"export const mine = 1;\n",
		);
		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text" }, { output: { dir: "src/hand" } }),
		);
		await until(() => io.stderr.includes("refused src/hand/entities.ts"));
		await Bun.sleep(200);
		expect(await readFile(join(dir, "src/hand/entities.ts"), "utf8")).toBe(
			"export const mine = 1;\n",
		);
		expect(io.stdout).not.toContain("restarted");
		expect((await pidsOf(dir)).length).toBe(1);
		await stop();
	}, 30_000);

	test("a command that ignores SIGTERM is killed after the grace period, and no process is left after exit (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await writeFile(join(dir, "child.mjs"), CHILD);
		const { io, stop } = await start(
			dir,
			["--run", `IGNORE_TERM=1 "${process.execPath}" child.mjs`],
			{ graceMs: 400 },
		);
		await until(async () => (await pidsOf(dir)).length === 1);
		const [first] = (await pidsOf(dir)) as [number];
		const changedAt = Date.now();
		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text", body: "text" }),
		);
		await until(() => io.stdout.includes("restarted "));
		// Not before the grace period: it ignored SIGTERM.
		expect(Date.now() - changedAt).toBeGreaterThanOrEqual(400);
		expect(alive(first)).toBe(false);
		await until(async () => (await pidsOf(dir)).length === 2);
		const [, second] = (await pidsOf(dir)) as [number, number];
		expect(await stop()).toBe(0);
		expect(alive(second)).toBe(false);
	}, 30_000);

	test("refuses a catalog module or an extends path outside the project (#328)", async () => {
		const outside = await temp();
		await writeFile(join(outside, "stages.ts"), "export const stages = [];\n");
		await writeFile(
			join(outside, "base.json"),
			`${JSON.stringify({ version: 1, entities: { Tag: { fields: { label: "text" } } } })}\n`,
		);
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		const io = memoryIo(dir);
		expect(
			await dev(
				sessionOf(io),
				["dev", "--stages", join(outside, "stages.ts")],
				{ handleSignals: false },
			),
		).toBe(1);
		expect(io.stderr).toContain("is outside the project");

		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text" }, { extends: [join(outside, "base.json")] }),
		);
		const { io: watching, stop } = await start(dir);
		expect(watching.stderr).toContain("refused extends");
		expect(watching.stderr).toContain("outside the project directory");
		expect(watching.stdout).not.toContain("wrote ");
		await stop();
	}, 30_000);

	test("in a workspace, an extends that names a package hoisted above the project is followed; a relative path out of it is still refused (#328)", async () => {
		const ws = await temp();
		await writeFile(
			join(ws, "package.json"),
			JSON.stringify({ name: "ws", private: true, workspaces: ["apps/*"] }),
		);
		const base = join(ws, "node_modules/@acme/base");
		await mkdir(base, { recursive: true });
		await writeFile(
			join(base, "package.json"),
			JSON.stringify({
				name: "@acme/base",
				exports: { "./afora.json": "./afora.json" },
			}),
		);
		const baseSpec = (fields: object) =>
			`${JSON.stringify({ version: 1, name: "base", entities: { Tag: { fields } } })}\n`;
		await writeFile(join(base, "afora.json"), baseSpec({ label: "text" }));
		const dir = join(ws, "apps/api");
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text" }, { extends: ["@acme/base"] }),
		);
		const { io, stop } = await start(dir);
		expect(io.stderr).not.toContain("refused");
		expect(io.stdout).toContain("wrote ");
		expect(io.stdout).toContain("node_modules/@acme/base/afora.json");
		await writeFile(
			join(base, "afora.json"),
			baseSpec({ label: "text", color: "text" }),
		);
		await until(() =>
			/changed \S*node_modules\/@acme\/base\/afora\.json/.test(io.stdout),
		);
		await stop();

		await mkdir(join(ws, "shared"));
		await writeFile(join(ws, "shared/afora.json"), baseSpec({ label: "text" }));
		await writeFile(
			join(dir, "afora.json"),
			spec({ title: "text" }, { extends: ["../../shared/afora.json"] }),
		);
		const relative = await start(dir);
		expect(relative.io.stderr).toContain(
			"refused extends ../../shared/afora.json",
		);
		await relative.stop();
	}, 30_000);

	test("a command that exits by itself leaves nothing behind: what it started is stopped with its group (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await writeFile(join(dir, "child.mjs"), CHILD);
		// The command starts child.mjs in the background and exits at once.
		const { stop } = await start(dir, [
			"--run",
			`"${process.execPath}" child.mjs & exit 0`,
		]);
		await until(async () => (await pidsOf(dir)).length === 1);
		const [orphan] = (await pidsOf(dir)) as [number];
		await Bun.sleep(200);
		expect(alive(orphan)).toBe(true);
		expect(await stop()).toBe(0);
		await until(() => !alive(orphan));
	}, 30_000);

	test.skipIf(process.platform === "win32")(
		"a closed terminal (SIGHUP) stops the command before afora ends (#328)",
		async () => {
			const dir = await temp();
			await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
			await writeFile(join(dir, "child.mjs"), CHILD);
			const afora = Bun.spawn(
				[
					process.execPath,
					join(import.meta.dir, "../src/bin.ts"),
					"dev",
					"--plain",
					"--run",
					`"${process.execPath}" child.mjs`,
				],
				{ cwd: dir, stdout: "pipe", stderr: "pipe" },
			);
			await until(async () => (await pidsOf(dir)).length === 1, 15_000);
			const [pid] = (await pidsOf(dir)) as [number];
			afora.kill("SIGHUP");
			expect(await afora.exited).toBe(0);
			expect(alive(pid)).toBe(false);
		},
		30_000,
	);

	test("without a spec it exits 1; a flag it does not take exits 2 (#328)", async () => {
		const dir = await temp();
		const io = memoryIo(dir);
		expect(await run(["dev"], io)).toBe(1);
		expect(io.stderr).toContain("Cannot read afora.json");
		const misuse = memoryIo(dir);
		expect(await run(["dev", "--watch"], misuse)).toBe(2);
		expect(await run(["dev", "--run", " "], memoryIo(dir))).toBe(2);
	});

	test("--json prints one JSON object per line (#328)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		const io = memoryIo(dir);
		const controller = new AbortController();
		const done = dev(sessionOf(io, { json: true }), ["dev"], {
			signal: controller.signal,
			handleSignals: false,
			debounceMs: 60,
		});
		await until(() => io.stdout.includes('"watching"'));
		controller.abort();
		expect(await done).toBe(0);
		const events = io.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(events[0]).toEqual({
			event: "wrote",
			path: "src/domain/entities.ts",
		});
		expect(events.at(-1)).toEqual({ event: "stopped" });
	}, 30_000);
});
