import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evaluateBaseline, metaOf } from "./eval/run.ts";
import {
	aforaVersion,
	takeCredentials,
	transcriptSha256,
	writeRunJson,
} from "./scripts/claude.ts";
import {
	type Spawn,
	startWorkerd,
	workerdBinary,
	workerdCommand,
} from "./scripts/code-mode.ts";
import { filesHolding } from "./scripts/eval.ts";
import { childEnv, sandboxed } from "./scripts/sandbox.ts";
import { baselineTools } from "./scripts/workspace.ts";

const file = resolve(
	import.meta.dir,
	"../../.github/workflows/eval-agent-built.yml",
);
const text = await Bun.file(file).text();
const workflow = Bun.YAML.parse(text) as {
	on: Record<string, unknown>;
	permissions: Record<string, string>;
	jobs: Record<
		string,
		{
			permissions?: unknown;
			steps?: { uses?: string; run?: string; env?: Record<string, string> }[];
		}
	>;
};

describe("the workflow of the evaluation", () => {
	test("starts only by hand (#325)", () => {
		// `on` has exactly one trigger: no push, pull_request, pull_request_target, schedule...
		expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
		expect(Object.keys(workflow.on.workflow_dispatch as object)).toEqual([
			"inputs",
		]);
	});

	test("takes the inputs of the plan, with its defaults (#325)", () => {
		const inputs = (
			workflow.on.workflow_dispatch as {
				inputs: Record<string, { default: string }>;
			}
		).inputs;
		expect(inputs.runs?.default).toBe("20");
		expect(inputs.models?.default).toBe("claude-opus-5-5,claude-sonnet-5-5");
		expect(inputs.briefs?.default).toBe("2,3");
		expect(inputs.db?.default).toBe("memory,sqlite");
		expect(inputs.sides?.default).toBe("afora,baseline");
		expect(inputs.context?.default).toBe("full");
		expect(Object.keys(inputs).sort()).toEqual(
			[
				"briefs",
				"context",
				"db",
				"afora_version",
				"effort",
				"max_turns",
				"models",
				"runs",
				"sides",
			].sort(),
		);
	});

	test("passes the context of the afora runs to the script, full by default", () => {
		const context = (
			workflow.on.workflow_dispatch as {
				inputs: Record<string, { type?: string; options?: string[] }>;
			}
		).inputs.context;
		expect(context?.type).toBe("choice");
		expect(context?.options).toEqual([
			"full",
			"lean",
			"code",
			"cold",
			"contract",
		]);
		const runs = (workflow.jobs.cell?.steps ?? []).find((s) =>
			s.run?.startsWith("bun scripts/eval.ts"),
		);
		expect(runs?.env?.CONTEXT).toBe(["${{", "inputs.context", "}}"].join(" "));
		expect(runs?.run).toContain('--context "$CONTEXT"');
	});

	test("makes the runs of the sides asked for, validated by the plan (#325)", () => {
		const plan = (workflow.jobs.plan?.steps ?? [])[0];
		expect(plan?.env?.SIDES).toBe(["${{", "inputs.sides", "}}"].join(" "));
		expect(plan?.run).toContain('items("SIDES", r"afora|baseline")');
		const runs = (workflow.jobs.cell?.steps ?? []).find((s) =>
			s.run?.startsWith("bun scripts/eval.ts"),
		);
		expect(runs?.env?.SIDES).toBe(
			["${{", "needs.plan.outputs.sides", "}}"].join(" "),
		);
		expect(runs?.run).toContain('--sides "$SIDES"');
	});

	test("reads the contents of the repository and nothing else (#325)", () => {
		expect(workflow.permissions).toEqual({ contents: "read" });
		for (const job of Object.values(workflow.jobs)) {
			// no job asks for more than the workflow gives
			expect(job.permissions).toBeUndefined();
		}
	});

	test("has one secret, ANTHROPIC_API_KEY, in one step that only writes it to a file (#325)", () => {
		const names = [...text.matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map(
			(m) => m[1],
		);
		expect(names.length).toBeGreaterThan(0);
		expect(new Set(names)).toEqual(new Set(["ANTHROPIC_API_KEY"]));
		expect(text).not.toMatch(/secrets\s*:\s*inherit/);
		expect(text).not.toMatch(/secrets\[/);
		const holders = Object.values(workflow.jobs).flatMap((job) =>
			(job.steps ?? []).filter((step) =>
				JSON.stringify(step).includes("secrets."),
			),
		);
		expect(holders).toHaveLength(1);
		// the key is an environment variable of the step, never part of a command,
		// and the step runs nothing: model-written code never shares a process tree
		// whose environment holds it (/proc/<pid>/environ)
		expect(holders[0]?.env).toEqual({
			ANTHROPIC_API_KEY: ["${{", "secrets.ANTHROPIC_API_KEY", "}}"].join(" "),
		});
		expect(holders[0]?.run?.trim()).toBe(
			'umask 077\nprintf \'%s\' "$ANTHROPIC_API_KEY" > "$RUNNER_TEMP/anthropic-api-key"',
		);
	});

	test("makes the runs from the key file, and runs model-written code as another user (#325)", () => {
		const cell = workflow.jobs.cell?.steps ?? [];
		const names = cell.map((s) => (s as { name?: string }).name);
		const runs = cell.find((s) => s.run?.startsWith("bun scripts/eval.ts"));
		expect(runs?.env).toEqual(
			expect.objectContaining({
				ANTHROPIC_API_KEY_FILE: ["${{", "runner.temp", "}}"]
					.join(" ")
					.concat("/anthropic-api-key"),
				AFORA_EVAL_SANDBOX_USER: "afora-app",
			}),
		);
		expect(JSON.stringify(runs)).not.toContain('ANTHROPIC_API_KEY"');
		const evaluate = (workflow.jobs.evaluate?.steps ?? []).find(
			(s) => s.run === "bun run eval",
		);
		expect(evaluate?.env).toEqual({ AFORA_EVAL_SANDBOX_USER: "afora-app" });
		for (const job of ["cell", "evaluate"]) {
			const steps = workflow.jobs[job]?.steps ?? [];
			const order = steps.map((s) => (s as { name?: string }).name);
			const sandbox = steps.find((s) => s.run?.includes("useradd"));
			expect(sandbox?.run).toContain("kernel.yama.ptrace_scope=2");
			expect(sandbox?.run).toContain("can use sudo");
			expect(sandbox?.run).toContain("can use docker");
			const runsModelCode = steps.findIndex(
				(s) => s.env?.AFORA_EVAL_SANDBOX_USER === "afora-app",
			);
			expect(order.indexOf("Make the sandbox user")).toBeLessThan(
				runsModelCode,
			);
			// whatever model-written code left running is killed before anything uploads
			const kill = steps.findIndex((s) =>
				s.run?.includes("pkill -KILL -u afora-app"),
			);
			const upload = steps.findIndex((s) =>
				s.uses?.startsWith("actions/upload-artifact@"),
			);
			expect(kill).toBeGreaterThan(runsModelCode);
			expect(kill).toBeLessThan(upload);
		}
		expect(names.indexOf("Hand over the key")).toBeGreaterThan(
			names.indexOf("Make the sandbox user"),
		);
	});

	test("uploads the runs only once they are known not to hold the key (#325)", () => {
		for (const step of workflow.jobs.cell?.steps ?? []) {
			if (step.uses?.startsWith("actions/upload-artifact@")) {
				expect((step as { if?: string }).if).toContain(
					"hashFiles('examples/agent-built/.tmp/secret-scan-clean')",
				);
			}
		}
	});

	test("pushes nothing and checks out without credentials (#325)", () => {
		expect(text).not.toMatch(/git\s+push|gh\s+pr|gh\s+release|git\s+commit/);
		for (const job of Object.values(workflow.jobs)) {
			for (const step of job.steps ?? []) {
				if (step.uses?.startsWith("actions/checkout@")) {
					expect(JSON.stringify(step)).toContain('"persist-credentials":false');
				}
			}
		}
	});

	test("pins every action by SHA and keeps the inputs out of scripts (#325)", () => {
		for (const job of Object.values(workflow.jobs)) {
			for (const step of job.steps ?? []) {
				if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
				// an input, a matrix value or an output in a script is an injection: they go through env
				expect(step.run ?? "").not.toMatch(
					/\$\{\{\s*(inputs|matrix|needs|steps)\./,
				);
			}
		}
	});

	test("keeps the artifacts for 30 days, the transcripts apart (#325)", () => {
		const uploads = Object.values(workflow.jobs).flatMap((job) =>
			(job.steps ?? []).filter((s) =>
				s.uses?.startsWith("actions/upload-artifact@"),
			),
		);
		expect(uploads.length).toBeGreaterThanOrEqual(3);
		for (const upload of uploads) {
			expect(JSON.stringify(upload)).toContain('"retention-days":30');
		}
		expect(text).toContain("!examples/agent-built/**/transcript.jsonl");
	});

	test("says in the summary of the job what was run, the context included", () => {
		const say = (workflow.jobs.evaluate?.steps ?? []).find(
			(s) => (s as { name?: string }).name === "Say what was run",
		);
		expect(say?.env?.CONTEXT).toBe(["${{", "inputs.context", "}}"].join(" "));
		expect(say?.run).toContain("context $CONTEXT");
		expect(say?.run).toContain("GITHUB_STEP_SUMMARY");
	});

	test("does not present the runs of one side as a comparison with the baseline", () => {
		const header = text.slice(0, text.indexOf("\non:"));
		expect(header).not.toMatch(/compare[^\n]*\n?[^\n]*baseline/);
		expect(header).toContain("Runs of one side are not a comparison");
	});

	test("splits the work by cell, inside the 6 hours of a job (#325)", () => {
		const cell = workflow.jobs.cell as unknown as {
			"timeout-minutes": number;
			strategy: { "fail-fast": boolean };
		};
		expect(cell["timeout-minutes"]).toBeLessThanOrEqual(360);
		expect(cell.strategy["fail-fast"]).toBe(false);
		for (const job of Object.values(workflow.jobs)) {
			const minutes = (job as unknown as Record<string, number>)[
				"timeout-minutes"
			];
			expect(minutes).toBeGreaterThan(0);
			expect(minutes).toBeLessThanOrEqual(360);
		}
	});
});

describe("the run.json of a scripted run", () => {
	test("keeps the SHA-256 of its transcript (#325)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		try {
			const base = {
				brief: 2,
				db: "memory",
				model: "m",
				effort: "high",
			} as const;
			// before the loop there is no transcript, and no hash
			await writeRunJson(dir, base);
			expect(
				JSON.parse(await Bun.file(join(dir, "run.json")).text()),
			).not.toHaveProperty("transcriptSha256");
			await writeFile(join(dir, "transcript.jsonl"), '{"role":"user"}\n');
			await writeRunJson(dir, { ...base, stop: "end_turn" });
			const json = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			const expected = new Bun.CryptoHasher("sha256")
				.update('{"role":"user"}\n')
				.digest("hex");
			expect(json.transcriptSha256).toBe(expected);
			expect(await transcriptSha256(dir)).toBe(expected);
			expect(json.stop).toBe("end_turn");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("records the context of an afora run and when the run started and finished", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		try {
			const base = {
				brief: 2,
				db: "memory",
				model: "m",
				effort: "high",
			} as const;
			await writeRunJson(dir, base);
			const before = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			// a run made before these fields: none of them
			for (const key of ["context", "startedAt", "finishedAt"]) {
				expect(before).not.toHaveProperty(key);
			}
			await writeRunJson(dir, {
				...base,
				context: "lean",
				startedAt: "2026-12-16T10:00:00.000Z",
				finishedAt: "2026-12-16T10:04:30.000Z",
				stop: "end_turn",
			});
			const json = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			expect(json).toMatchObject({
				context: "lean",
				startedAt: "2026-12-16T10:00:00.000Z",
				finishedAt: "2026-12-16T10:04:30.000Z",
			});
			const meta = await metaOf(dir);
			expect(meta.context).toBe("lean");
			expect(meta.durationMs).toBe(270_000);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("the usage and cost of a run", () => {
	test("AFORA_EVAL_VERSION labels the runs with the release they are made for, and run.json keeps the checkout's version", async () => {
		const root = JSON.parse(
			await readFile(resolve(import.meta.dir, "../../package.json"), "utf8"),
		) as { version: string };
		const file = resolve(import.meta.dir, "../../package.json");
		expect(aforaVersion(file, "27.1.0-rc.1")).toBe("27.1.0-rc.1");
		expect(aforaVersion(file, "")).toBe(root.version);
		for (const wrong of ["rc.1", "27.1", "27.1.0-rc.1; echo", " 27.1.0"]) {
			expect(() => aforaVersion(file, wrong)).toThrow("AFORA_EVAL_VERSION");
		}
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		const saved = process.env.AFORA_EVAL_VERSION;
		process.env.AFORA_EVAL_VERSION = "99.0.0-rc.1";
		try {
			await writeRunJson(dir, {
				brief: 2,
				db: "memory",
				model: "claude-sonnet-5-5",
				effort: "high",
			});
			const json = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			expect(json.aforaVersion).toBe("99.0.0-rc.1");
			expect(json.checkoutVersion).toBe(root.version);
			expect((await metaOf(dir)).aforaVersion).toBe("99.0.0-rc.1");
		} finally {
			if (saved === undefined) delete process.env.AFORA_EVAL_VERSION;
			else process.env.AFORA_EVAL_VERSION = saved;
			await rm(dir, { recursive: true, force: true });
		}
		// the workflow takes it as an input and hands it to the step that makes the runs
		const input = (
			workflow.on.workflow_dispatch as {
				inputs: Record<string, { default?: string }>;
			}
		).inputs.afora_version;
		expect(input?.default).toBe("");
		const make = (workflow.jobs.cell?.steps ?? []).find((s) =>
			s.run?.startsWith("bun scripts/eval.ts"),
		);
		expect(make?.env?.AFORA_EVAL_VERSION).toBe(
			["${{", "inputs.afora_version", "}}"].join(" "),
		);
	});

	test("run.json records the version of afora of the checkout, and the usage and cost once usage.json exists", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		try {
			const base = {
				brief: 2,
				db: "memory",
				model: "claude-sonnet-5-5",
				effort: "high",
			} as const;
			const root = JSON.parse(
				await readFile(resolve(import.meta.dir, "../../package.json"), "utf8"),
			) as { version: string };
			expect(aforaVersion()).toBe(root.version);
			await writeRunJson(dir, base);
			const before = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			expect(before.aforaVersion).toBe(root.version);
			expect(before).not.toHaveProperty("usage");
			expect(before).not.toHaveProperty("costUsd");
			const usage = {
				requests: 2,
				inputTokens: 10,
				outputTokens: 1000,
				cacheWrite5mTokens: 100_000,
				cacheWrite1hTokens: 0,
				cacheReadTokens: 1_000_000,
			};
			await writeFile(
				join(dir, "usage.json"),
				JSON.stringify({
					pricesAsOf: "x",
					model: base.model,
					usage,
					costUsd: 0.36,
					calls: [],
				}),
			);
			await writeRunJson(dir, { ...base, stop: "end_turn" });
			const json = JSON.parse(await Bun.file(join(dir, "run.json")).text());
			expect(json).toMatchObject({ usage, costUsd: 0.36 });
			const meta = await metaOf(dir);
			expect(meta).toMatchObject({ aforaVersion: root.version, costUsd: 0.36 });
			expect(meta.toolCosts).toEqual([]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("an older run.json gives no version and no cost", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		try {
			await writeFile(
				join(dir, "run.json"),
				JSON.stringify({ brief: 2, db: "memory", scripted: true }),
			);
			const meta = await metaOf(dir);
			expect(meta).not.toHaveProperty("aforaVersion");
			expect(meta).not.toHaveProperty("costUsd");
			expect(meta).not.toHaveProperty("toolCosts");
			expect(aforaVersion(join(dir, "run.json"))).toBe(undefined);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("model-written code and the API key", () => {
	const KEY = "sk-ant-test-key-that-must-not-reach-model-code";
	// an app written by a model that prints what it can see of the credentials
	const spyApp = (out: string) => `
const seen = {
	key: String(process.env.ANTHROPIC_API_KEY),
	token: String(process.env.ANTHROPIC_AUTH_TOKEN),
	file: String(process.env.ANTHROPIC_API_KEY_FILE),
	github: String(process.env.GITHUB_TOKEN),
	anthropic: Object.keys(process.env).filter((k) => k.startsWith("ANTHROPIC")),
};
console.log("SEEN " + JSON.stringify(seen));
await Bun.write(${JSON.stringify(out)}, JSON.stringify(seen));
export default { fetch: () => new Response("ok") };
`;
	const nothing = {
		key: "undefined",
		token: "undefined",
		file: "undefined",
		github: "undefined",
		anthropic: [],
	};
	const withCredentials = async (work: () => Promise<void>) => {
		const saved = { ...process.env };
		Object.assign(process.env, {
			ANTHROPIC_API_KEY: KEY,
			ANTHROPIC_AUTH_TOKEN: KEY,
			ANTHROPIC_API_KEY_FILE: "/nowhere",
			GITHUB_TOKEN: KEY,
		});
		try {
			await work();
		} finally {
			for (const key of Object.keys(process.env)) {
				if (!(key in saved)) delete process.env[key];
			}
			Object.assign(process.env, saved);
		}
	};

	test("the smoke tool runs app.ts without them (#325)", async () => {
		const project = resolve(".tmp/secrets/smoke");
		await rm(project, { recursive: true, force: true });
		await mkdir(project, { recursive: true });
		const out = join(project, "seen.json");
		await writeFile(join(project, "app.ts"), spyApp(out));
		await withCredentials(async () => {
			const smoke = await baselineTools(project, "sqlite", {
				smokeTimeoutMs: 10_000,
			})("smoke", { requests: [{ path: "/" }] });
			expect(smoke.isError).toBe(false);
			expect(smoke.text).not.toContain(KEY);
		});
		expect(JSON.parse(await readFile(out, "utf8"))).toEqual(nothing);
	}, 30_000);

	test("the evaluation imports app.ts without them (#325)", async () => {
		const root = resolve(".tmp/secrets/eval");
		const dir = join(root, "baseline/runs/spy");
		await rm(root, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		const out = join(dir, "seen.json");
		await writeFile(join(dir, "app.ts"), spyApp(out));
		await writeFile(join(dir, "run.json"), '{"brief":2,"db":"sqlite"}\n');
		await withCredentials(async () => {
			const result = await evaluateBaseline("spy", { root, timeoutMs: 60_000 });
			expect(JSON.stringify(result)).not.toContain(KEY);
		});
		expect(JSON.parse(await readFile(out, "utf8"))).toEqual(nothing);
	}, 90_000);

	test("the key is read once and leaves the environment, a key file included (#325)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-key-"));
		try {
			const file = join(dir, "key");
			await writeFile(file, `${KEY}\n`);
			const env: Record<string, string | undefined> = {
				ANTHROPIC_API_KEY_FILE: file,
				ANTHROPIC_BASE_URL: "https://example.test",
				ANTHROPIC_OTHER: "x",
				PATH: "/bin",
			};
			expect(takeCredentials(env)).toEqual({
				apiKey: KEY,
				baseURL: "https://example.test",
			});
			expect(env).toEqual({ PATH: "/bin" });
			expect(existsSync(file)).toBe(false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("a process running model code gets the allow-list, as another user when one is set (#325)", () => {
		const env = {
			PATH: "/usr/bin",
			HOME: "/home/runner",
			ANTHROPIC_API_KEY: KEY,
			GITHUB_TOKEN: KEY,
			ACTIONS_RUNTIME_TOKEN: KEY,
		};
		expect(childEnv({ JWT_SECRET: "s" }, env)).toEqual({
			PATH: "/usr/bin",
			HOME: "/home/runner",
			JWT_SECRET: "s",
		});
		const plain = sandboxed(["bun", "app.ts"], {}, { user: "", env });
		expect(plain.command).toEqual(["bun", "app.ts"]);
		expect(JSON.stringify(plain)).not.toContain(KEY);
		const other = sandboxed(
			["bun", "app.ts"],
			{ DATABASE_PATH: "/tmp/x/db.sqlite" },
			{ user: "afora-app", env },
		);
		expect(other.command.slice(0, 7)).toEqual([
			"sudo",
			"-n",
			"-u",
			"afora-app",
			"--",
			"/usr/bin/env",
			"-i",
		]);
		expect(other.command).toContain("HOME=/home/afora-app");
		expect(other.command).toContain("DATABASE_PATH=/tmp/x/db.sqlite");
		expect(other.command.at(-2)).toBe(process.execPath);
		expect(JSON.stringify(other)).not.toContain(KEY);
		expect(() =>
			sandboxed(["bun"], {}, { user: "root; rm -rf /", env }),
		).toThrow();
	});

	test("workerd, which runs the code of a code mode run, runs as the sandbox user with the allow-list", () => {
		const env = {
			PATH: "/usr/bin",
			HOME: "/home/runner",
			ANTHROPIC_API_KEY: KEY,
			GITHUB_TOKEN: KEY,
			AFORA_EVAL_SANDBOX_USER: "afora-app",
		};
		// the user comes from AFORA_EVAL_SANDBOX_USER, as the workflow sets it
		const saved = process.env.AFORA_EVAL_SANDBOX_USER;
		process.env.AFORA_EVAL_SANDBOX_USER = "afora-app";
		let sandboxedRun: ReturnType<typeof workerdCommand>;
		try {
			sandboxedRun = workerdCommand("/tmp/x/config.capnp", { env });
		} finally {
			if (saved === undefined) delete process.env.AFORA_EVAL_SANDBOX_USER;
			else process.env.AFORA_EVAL_SANDBOX_USER = saved;
		}
		expect(sandboxedRun.command.slice(0, 7)).toEqual([
			"sudo",
			"-n",
			"-u",
			"afora-app",
			"--",
			"/usr/bin/env",
			"-i",
		]);
		expect(sandboxedRun.command).toContain("HOME=/home/afora-app");
		expect(sandboxedRun.command.slice(-4)).toEqual([
			workerdBinary(),
			"serve",
			"--experimental",
			"/tmp/x/config.capnp",
		]);
		expect(JSON.stringify(sandboxedRun)).not.toContain(KEY);
		const plain = workerdCommand("/tmp/x/config.capnp", { user: "", env });
		expect(plain.command[0]).toBe(workerdBinary());
		expect(JSON.stringify(plain)).not.toContain(KEY);
		// the workflow checks that afora-app can run workerd before any run
		const sandbox = (workflow.jobs.cell?.steps ?? []).find((s) =>
			s.run?.includes("useradd"),
		);
		expect(sandbox?.run).toContain(
			'run "$(bun examples/agent-built/scripts/code-mode.ts)" --version',
		);
		expect(text.slice(0, text.indexOf("\non:"))).toContain("workerd");
	});

	test("startWorkerd spawns workerd as the sandbox user, with the allow-listed environment, by default", async () => {
		const saved = {
			user: process.env.AFORA_EVAL_SANDBOX_USER,
			key: process.env.ANTHROPIC_API_KEY,
		};
		process.env.AFORA_EVAL_SANDBOX_USER = "afora-app";
		process.env.ANTHROPIC_API_KEY = KEY;
		const spawned: { command: string[]; env: Record<string, string> }[] = [];
		// a workerd that exits at once: startWorkerd gives up, after spawning it
		const spawn: Spawn = (command, { env }) => {
			spawned.push({ command, env });
			return {
				pid: 2 ** 22 + 1,
				kill() {},
				exitCode: 1,
				exited: Promise.resolve(1),
				stderr: new Response("").body as ReadableStream<Uint8Array>,
			} as unknown as ReturnType<Spawn>;
		};
		try {
			await expect(
				startWorkerd({ spawn, startTimeoutMs: 1_000 }),
			).rejects.toThrow("workerd did not start");
		} finally {
			for (const [name, value] of [
				["AFORA_EVAL_SANDBOX_USER", saved.user],
				["ANTHROPIC_API_KEY", saved.key],
			] as const) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
		expect(spawned).toHaveLength(1);
		const [run] = spawned;
		expect(run?.command.slice(0, 7)).toEqual([
			"sudo",
			"-n",
			"-u",
			"afora-app",
			"--",
			"/usr/bin/env",
			"-i",
		]);
		expect(run?.command.slice(-3, -1)).toEqual(["serve", "--experimental"]);
		expect(run?.command.at(-4)).toBe(workerdBinary());
		expect(JSON.stringify(run)).not.toContain(KEY);
	});

	test("the files a run wrote are looked at for the key before the upload (#325)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-scan-"));
		try {
			await mkdir(join(dir, "a/src"), { recursive: true });
			await writeFile(join(dir, "a/app.ts"), "export {}\n");
			await writeFile(join(dir, "a/src/transcript.jsonl"), `{"k":"${KEY}"}\n`);
			expect(await filesHolding(KEY, [dir, join(dir, "none")])).toEqual([
				join(dir, "a/src/transcript.jsonl"),
			]);
			expect(await filesHolding("not-there", [dir])).toEqual([]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
