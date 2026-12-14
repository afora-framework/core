import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { transcriptSha256, writeRunJson } from "./scripts/claude.ts";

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
		expect(Object.keys(inputs).sort()).toEqual(
			["briefs", "db", "effort", "max_turns", "models", "runs"].sort(),
		);
	});

	test("reads the contents of the repository and nothing else (#325)", () => {
		expect(workflow.permissions).toEqual({ contents: "read" });
		for (const job of Object.values(workflow.jobs)) {
			// no job asks for more than the workflow gives
			expect(job.permissions).toBeUndefined();
		}
	});

	test("has one secret, ANTHROPIC_API_KEY, in the one step that makes the runs (#325)", () => {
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
		expect(holders[0]?.run).toContain("scripts/eval.ts");
		// the key is an environment variable of the step, never part of a command
		expect(holders[0]?.env).toEqual(
			expect.objectContaining({
				ANTHROPIC_API_KEY: ["${{", "secrets.ANTHROPIC_API_KEY", "}}"].join(" "),
			}),
		);
		expect(holders[0]?.run).not.toContain("secrets.");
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
				// an input or a matrix value in a script is an injection: they go through env
				expect(step.run ?? "").not.toMatch(/\$\{\{\s*(inputs|matrix)\./);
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
});
