import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { formulasUsedIn, withoutFormulas } from "./eval/contract.ts";
import { metaOf } from "./eval/run.ts";
import { Budget } from "./scripts/budget.ts";
import { buildAgentRun, systemPrompt } from "./scripts/build-with-agent.ts";
import { makeRun } from "./scripts/eval.ts";
import { connectMcp, type McpSession } from "./scripts/mcp.ts";
import { jobName, jobsOf, planOf, reservationsOf } from "./scripts/plan.ts";
import { agentInstructions } from "./scripts/prompts.ts";
import { replay } from "./scripts/replay.ts";

setDefaultTimeout(120_000);

// two levels below the project, as runs/ are: the run's tsconfig extends ours
const TMP = resolve(import.meta.dir, ".tmp", `formulas-${process.pid}`);
afterAll(() => rm(TMP, { recursive: true, force: true }));

const POST = { fields: { title: "text" }, change: ["title"] };
const PUBLISHABLE = { ...POST, formulas: ["publishable"] };

// no command: a patch that adds a formula is valid on its own
const spec = (post: object) => ({
	version: 1,
	provider: "inMemory",
	output: { dir: "src/domain" },
	entities: { Post: post },
	repositories: { Posts: { entity: "Post", actions: ["findById", "create"] } },
});

/** Every file of `dir` with its text. */
async function filesOf(dir: string): Promise<Record<string, string>> {
	const found: Record<string, string> = {};
	for (const entry of await readdir(dir, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (!entry.isFile()) continue;
		const file = join(entry.parentPath, entry.name);
		found[file.slice(dir.length + 1)] = await readFile(file, "utf8");
	}
	return found;
}

let made = 0;
/** A project with the tsconfig a run has, and a server on it. */
async function project(): Promise<{ dir: string; mcp: McpSession }> {
	const dir = join(TMP, `p${++made}`);
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "tsconfig.json"),
		JSON.stringify({ extends: "../../../tsconfig.json", include: ["src"] }),
	);
	return { dir, mcp: await connectMcp(dir) };
}

/** Calls that would give the project formulas, each after `spec(POST)` is written. */
const CALLS: readonly [string, string, Record<string, unknown>][] = [
	["write", "afora_spec_write", { spec: spec(PUBLISHABLE), generate: true }],
	[
		"upsert",
		"afora_spec_upsert",
		{ kind: "entity", name: "Post", declaration: PUBLISHABLE, generate: true },
	],
	[
		"a JSON patch",
		"afora_spec_upsert",
		{
			ops: [
				{ op: "add", path: "/entities/Post/formulas", value: ["publishable"] },
			],
			generate: true,
		},
	],
	[
		"a merge patch sent as text",
		"afora_spec_upsert",
		{
			ops: JSON.stringify({
				entities: { Post: { formulas: ["publishable"] } },
			}),
		},
	],
];

describe("the variant without formulas", () => {
	for (const [what, tool, args] of CALLS) {
		test(`off refuses ${what} and leaves the project as it was (#699)`, async () => {
			const { dir, mcp } = await project();
			try {
				const off = withoutFormulas(mcp, dir);
				const first = await off.callTool("afora_spec_write", {
					spec: spec(POST),
					generate: true,
				});
				expect(first.isError).toBe(false);
				const before = await filesOf(dir);
				const result = await off.callTool(tool, args);
				expect(result.isError).toBe(true);
				expect(result.text).toContain("Formulas are not available");
				expect(await filesOf(dir)).toEqual(before);
				// the negative control: the server itself writes it
				const written = await mcp.callTool(tool, args);
				expect(written.isError).toBe(false);
				expect(JSON.parse(written.text).written).toBe(true);
				expect(await formulasUsedIn(dir)).toEqual(["publishable"]);
			} finally {
				await mcp.close();
			}
		});
	}

	test("off refuses a patch with formulas when there is no afora.json yet (#699)", async () => {
		const ops = { entities: { Post: PUBLISHABLE } };
		for (const args of [
			{ ops },
			{ ops: JSON.stringify(ops), generate: true },
		]) {
			const { dir, mcp } = await project();
			try {
				const before = await filesOf(dir);
				const result = await withoutFormulas(mcp, dir).callTool(
					"afora_spec_upsert",
					args,
				);
				expect(result.isError).toBe(true);
				expect(result.text).toContain("Formulas are not available");
				expect(await filesOf(dir)).toEqual(before);
				// the negative control: the server starts from an empty spec
				const written = await mcp.callTool("afora_spec_upsert", args);
				expect(JSON.parse(written.text).written).toBe(true);
				expect(await formulasUsedIn(dir)).toEqual(["publishable"]);
			} finally {
				await mcp.close();
			}
		}
	});

	test("off refuses a spec written by `path`, and takes one with no formulas (#699)", async () => {
		const { dir, mcp } = await project();
		try {
			const off = withoutFormulas(mcp, dir);
			await mkdir(join(dir, "shared"), { recursive: true });
			await writeFile(
				join(dir, "shared/afora.json"),
				JSON.stringify({ version: 1 }),
			);
			const root = await off.callTool("afora_spec_write", {
				spec: { ...spec(POST), extends: ["./shared/afora.json"] },
			});
			expect(root.isError).toBe(false);
			const before = await filesOf(dir);
			const extended = await off.callTool("afora_spec_write", {
				path: "shared/afora.json",
				spec: {
					version: 1,
					entities: { Note: { fields: { title: "text" }, formulas: [] } },
				},
			});
			// an empty list is no formula
			expect(extended.isError).toBe(false);
			const refused = await off.callTool("afora_spec_write", {
				path: "shared/afora.json",
				spec: { version: 1, entities: { Note: PUBLISHABLE } },
			});
			expect(refused.isError).toBe(true);
			expect(Object.keys(await filesOf(dir))).toEqual(Object.keys(before));
			expect(await formulasUsedIn(dir)).toEqual([]);
			// a record plugin and a resource are no formula
			const plugins = await off.callTool("afora_spec_upsert", {
				kind: "entity",
				name: "Account",
				declaration: { fields: {}, plugins: ["authenticatable"] },
			});
			expect(plugins.isError).toBe(false);
		} finally {
			await mcp.close();
		}
	});

	test("a replay of an off run refuses what the run refused (#699)", async () => {
		const calls = [
			{
				tool: "afora_spec_write",
				arguments: { spec: spec(POST) },
				isError: false,
			},
			{
				tool: "afora_spec_write",
				arguments: { spec: spec(PUBLISHABLE) },
				isError: true,
			},
			{ tool: "afora_generate", arguments: {}, isError: false },
		];
		const dir = join(TMP, "replayed");
		await replay(calls, dir, { formulas: "off", repairs: true });
		expect(await formulasUsedIn(dir)).toEqual([]);
		// the negative control: without the wrapper the replay is not the run
		await expect(replay(calls, dir, { repairs: true })).rejects.toThrow(
			/succeeded on replay but failed/,
		);
	});

	test("the on prompt is byte for byte that of every run; off adds one line (#699)", async () => {
		const { mcp } = await project();
		try {
			for (const brief of [2, 6] as const) {
				const today = await systemPrompt(mcp, "memory", brief, "full");
				expect(await systemPrompt(mcp, "memory", brief, "full", "on")).toBe(
					today,
				);
				const instructions = agentInstructions("memory", brief);
				const off = await systemPrompt(mcp, "memory", brief, "full", "off");
				expect(off).toBe(
					today.replace(
						instructions,
						`${instructions}\n- Formulas are not available in this run: declare each use case yourself (no \`formulas\`).`,
					),
				);
				expect(off).not.toBe(today);
			}
		} finally {
			await mcp.close();
		}
	});

	test("a run records its variant and what it used, from brief 6 (#699)", async () => {
		/** A client that writes the spec with formulas, then stops. */
		const client = () => {
			const usage = { input_tokens: 0, output_tokens: 1 };
			const replies = [
				{
					content: [
						{
							type: "tool_use",
							id: "1",
							name: "afora_spec_write",
							input: { spec: spec(PUBLISHABLE) },
						},
					],
					stop_reason: "tool_use",
					usage,
				},
				{ content: [], stop_reason: "end_turn", usage },
			];
			return {
				beta: {
					messages: {
						stream: () => ({ finalMessage: async () => replies.shift() }),
					},
				},
			} as unknown as Anthropic;
		};
		const run = async (brief: 2 | 6, formulas?: "on" | "off") => {
			const dir = join(TMP, `run-${brief}-${formulas}`);
			await buildAgentRun(
				client(),
				{
					options: { model: "claude-sonnet-5-5", effort: "high" },
					brief,
					db: "memory",
					maxTurns: 3,
					budget: new Budget(1),
					...(formulas ? { formulas } : {}),
				},
				dir,
			);
			return {
				dir,
				json: JSON.parse(await readFile(join(dir, "run.json"), "utf8")),
			};
		};
		const [on, off, old] = [await run(6), await run(6, "off"), await run(2)];
		expect(on.json).toMatchObject({
			formulas: "on",
			formulasUsed: ["publishable"],
		});
		expect(off.json).toMatchObject({ formulas: "off", formulasUsed: [] });
		expect((await metaOf(off.dir)).formulas).toBe("off");
		expect(existsSync(join(off.dir, "afora.json"))).toBe(false);
		expect(await readFile(join(off.dir, "prompts.md"), "utf8")).toContain(
			"Formulas are not available",
		);
		// and the job of a plan carries it to the run
		const job = {
			side: "afora" as const,
			model: "claude-sonnet-5-5",
			brief: 6 as const,
			db: "memory" as const,
			formulas: "off" as const,
			index: 1,
		};
		const root = join(TMP, "made");
		await makeRun(
			client(),
			{ effort: "high", maxTurns: 3 },
			job,
			"job",
			new Budget(1),
			{ root },
		);
		expect((await metaOf(join(root, "runs/job"))).formulas).toBe("off");

		expect(old.json.formulas).toBeUndefined();
		expect(old.json.formulasUsed).toBeUndefined();
	});
});

describe("--formulas", () => {
	const args = (...more: string[]) =>
		planOf(["--runs=2", "--briefs=6,7", ...more], {});

	test("is on alone by default, and each run of a plan has a name of its own (#699)", () => {
		expect(args().formulas).toEqual(["on"]);
		const plan = args("--formulas=on,off");
		const jobs = jobsOf(plan);
		// two afora variants and one baseline, per brief and index
		expect(jobs.length).toBe(2 * 2 * 3);
		// the two sides have a parent directory each
		const names = jobs.map((job) => `${job.side}/${jobName(job, "s")}`);
		expect(new Set(names).size).toBe(names.length);
		expect(names.filter((name) => name.includes("-noformulas-")).length).toBe(
			4,
		);
		expect(jobs.filter((job) => job.side === "baseline")).toEqual(
			jobsOf(args()).filter((job) => job.side === "baseline"),
		);
		// a group holds both variants and the baseline
		const [group = 0] = reservationsOf(jobs).values();
		const [alone = 0] = reservationsOf(jobsOf(args())).values();
		expect(reservationsOf(jobs).size).toBe(4);
		expect(group).toBeGreaterThan(alone);
	});

	test("off is refused with briefs 1 to 5 and with another context (#699)", () => {
		for (const refused of [
			["--briefs=2", "--formulas=off"],
			["--briefs=2,6", "--formulas=on,off"],
			["--context=cold", "--formulas=off"],
			["--context=contract", "--formulas=on,off"],
			["--context=code", "--formulas=off"],
			["--context=lean", "--formulas=off"],
			["--formulas=no"],
			["--formulas="],
		]) {
			expect(() => args(...refused)).toThrow("--formulas");
		}
		// and `on` with any of them
		expect(planOf(["--briefs=2", "--context=cold"], {}).formulas).toEqual([
			"on",
		]);
	});
});
