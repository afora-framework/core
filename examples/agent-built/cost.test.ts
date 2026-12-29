import { describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	backfill,
	EVALUATIONS,
	fetchTranscripts,
	unsafeMember,
} from "./scripts/backfill-usage.ts";
import { Budget } from "./scripts/budget.ts";
import { makeRun } from "./scripts/eval.ts";
import { PRICES, PRICES_AS_OF, priceOf } from "./scripts/prices.ts";
import {
	costOf,
	DEFAULT_CHARS_PER_TOKEN,
	parseTranscript,
	type TranscriptEntry,
	usageOfResponse,
	usageReport,
	writeUsageJson,
} from "./scripts/usage.ts";

const SONNET = "claude-sonnet-5-5";

const usage = (input: number, write: number, read: number, output: number) => ({
	input_tokens: input,
	cache_creation_input_tokens: write,
	cache_read_input_tokens: read,
	cache_creation: {
		ephemeral_5m_input_tokens: write,
		ephemeral_1h_input_tokens: 0,
	},
	output_tokens: output,
});
const toolUse = (id: string, name: string) => ({
	type: "tool_use",
	id,
	name,
	input: {},
});
const toolResult = (id: string, chars: number) => ({
	type: "tool_result",
	tool_use_id: id,
	content: "x".repeat(chars),
});

/** Three requests: two calls, then one, then an answer. */
const transcript: TranscriptEntry[] = [
	{ role: "user", content: "the brief" },
	{
		role: "assistant",
		content: [toolUse("a", "afora_catalog"), toolUse("b", "afora_docs")],
		usage: usage(10, 1000, 0, 100),
	},
	{ role: "user", content: [toolResult("a", 300), toolResult("b", 100)] },
	{
		role: "assistant",
		content: [toolUse("c", "afora_spec_upsert")],
		usage: usage(10, 500, 1000, 40),
	},
	{ role: "user", content: [toolResult("c", 50)] },
	{
		role: "assistant",
		content: [{ type: "text", text: "done" }],
		usage: usage(10, 0, 2000, 20),
	},
];

describe("the prices", () => {
	test("are dated, per million tokens, with the cache priced by lifetime", () => {
		expect(PRICES_AS_OF).toBe("2026-11-03");
		expect(PRICES[SONNET]).toEqual({
			input: 2,
			output: 10,
			cacheWrite5m: 2.5,
			cacheWrite1h: 4,
			cacheRead: 0.1,
		});
		expect(PRICES["claude-opus-5-5"]).toEqual({
			input: 4,
			output: 20,
			cacheWrite5m: 5,
			cacheWrite1h: 8,
			cacheRead: 0.2,
		});
		expect(priceOf("no-such-model")).toBe(undefined);
	});

	test("a response's usage is priced by its kind of token", () => {
		const price = PRICES[SONNET] as (typeof PRICES)[string];
		const one = usageOfResponse({
			input_tokens: 1_000_000,
			output_tokens: 1_000_000,
			cache_creation_input_tokens: 3_000_000,
			cache_creation: {
				ephemeral_5m_input_tokens: 1_000_000,
				ephemeral_1h_input_tokens: 2_000_000,
			},
			cache_read_input_tokens: 1_000_000,
		});
		expect(costOf(one, price)).toBeCloseTo(2 + 10 + 2.5 + 8 + 0.1, 9);
		// a cache write without its split is a 5-minute write, what the scripts ask for
		const unsplit = usageOfResponse({
			input_tokens: 0,
			output_tokens: 0,
			cache_creation_input_tokens: 1_000_000,
			cache_creation: null,
		});
		expect(unsplit.cacheWrite5mTokens).toBe(1_000_000);
		expect(costOf(unsplit, price)).toBeCloseTo(2.5, 9);
	});
});

describe("usage.json", () => {
	test("sums the usage of every request and prices it", () => {
		const report = usageReport(transcript, { model: SONNET });
		expect(report.pricesAsOf).toBe(PRICES_AS_OF);
		expect(report.usage).toEqual({
			requests: 3,
			inputTokens: 30,
			outputTokens: 160,
			cacheWrite5mTokens: 1500,
			cacheWrite1hTokens: 0,
			cacheReadTokens: 3000,
		});
		// 3520 + 1770 + 420 millionths of a dollar
		expect(report.costUsd).toBe(0.00571);
	});

	test("gives each call its output tokens and the tokens its result added to the next request", () => {
		const { calls } = usageReport(transcript, { model: SONNET });
		expect(calls).toEqual([
			// 100 output tokens for two calls; the prompt grew by 1510 - 1010 - 100 = 400, shared 300/100
			{
				tool: "afora_catalog",
				request: 1,
				outputTokens: 50,
				resultTokens: 300,
				resultFrom: "delta",
				// 50 at $10, 300 written at $2.50 and read once more at $0.10
				costUsd: 0.00128,
			},
			{
				tool: "afora_docs",
				request: 1,
				outputTokens: 50,
				resultTokens: 100,
				resultFrom: "delta",
				costUsd: 0.00076,
			},
			// 2010 - 1510 - 40 = 460, read by no later request
			{
				tool: "afora_spec_upsert",
				request: 2,
				outputTokens: 40,
				resultTokens: 460,
				resultFrom: "delta",
				costUsd: 0.00155,
			},
		]);
	});

	test("estimates a result from its length when the growth does not isolate it", () => {
		const shrunk = transcript.map((entry, index) =>
			index === 3 ? { ...entry, usage: usage(10, 0, 900, 40) } : entry,
		);
		const { calls } = usageReport(shrunk, { model: SONNET });
		// the second request's prompt is smaller than the first: no delta for request 1
		expect(calls[0]?.resultFrom).toBe("estimate");
		// the run's own isolated result gives the characters per token: 50 / (2010 - 910 - 40)
		const perToken = 50 / (2010 - 910 - 40);
		expect(calls[0]?.resultTokens).toBe(Math.round(300 / perToken));
		expect(calls[2]?.resultFrom).toBe("delta");
	});

	test("a run that failed counts the results it sent; one that stopped counts none", () => {
		const cut = transcript.slice(0, 3);
		const failed = usageReport(cut, { model: SONNET, failed: true });
		expect(failed.calls.map((c) => c.resultFrom)).toEqual([
			"estimate",
			"estimate",
		]);
		expect(failed.calls[0]?.resultTokens).toBe(
			Math.round(300 / DEFAULT_CHARS_PER_TOKEN),
		);
		const stopped = usageReport(cut, { model: SONNET });
		expect(stopped.calls.map((c) => [c.resultFrom, c.resultTokens])).toEqual([
			["not sent", 0],
			["not sent", 0],
		]);
	});

	test("prices each request at the model that answered it, and gives no cost for a model without a price", () => {
		const fallback = transcript.map((entry, index) =>
			index === 5 ? { ...entry, model: "claude-opus-5-5" } : entry,
		);
		// the last request at the Opus price: 10*4 + 2000*0.2 + 20*20 = 840 instead of 420
		expect(usageReport(fallback, { model: SONNET }).costUsd).toBe(0.00613);
		const unknown = usageReport(transcript, { model: "no-such-model" });
		expect(unknown).not.toHaveProperty("costUsd");
		expect(unknown.usage.requests).toBe(3);
		expect(unknown.calls[0]).not.toHaveProperty("costUsd");
		expect(unknown.unpricedModels).toEqual(["no-such-model"]);
		expect(usageReport(transcript, { model: SONNET })).not.toHaveProperty(
			"unpricedModels",
		);
	});

	test("a dated model id is priced as the model it dates, and a run without a price says so when usage.json is written", async () => {
		expect(priceOf(`${SONNET}-20261101`)).toEqual(PRICES[SONNET]);
		expect(priceOf("claude-opus-5-5-20260401")).toEqual(
			PRICES["claude-opus-5-5"],
		);
		expect(priceOf("claude-sonnet-5")).toBe(undefined);
		expect(priceOf(`${SONNET}-2026`)).toBe(undefined);
		const dated = transcript.map((entry) =>
			entry.role === "assistant"
				? { ...entry, model: `${SONNET}-20261101` }
				: entry,
		);
		expect(usageReport(dated, { model: SONNET }).costUsd).toBe(
			usageReport(transcript, { model: SONNET }).costUsd as number,
		);
		// a fallback model the table does not have: no cost, and a warning
		const fallback = transcript.map((entry, index) =>
			index === 5 ? { ...entry, model: "claude-sonnet-5" } : entry,
		);
		const report = usageReport(fallback, { model: SONNET });
		expect(report).not.toHaveProperty("costUsd");
		expect(report.unpricedModels).toEqual(["claude-sonnet-5"]);
		const dir = await mkdtemp(join(tmpdir(), "afora-usage-"));
		try {
			const warnings: string[] = [];
			await writeUsageJson(dir, report, (message) => warnings.push(message));
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("claude-sonnet-5");
			await writeUsageJson(
				dir,
				usageReport(transcript, { model: SONNET }),
				(message) => warnings.push(message),
			);
			expect(warnings).toHaveLength(1);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a run that fails while it is made", () => {
	test("records the usage of its requests, the failed one included, in usage.json and run.json", async () => {
		const root = resolve(".tmp/test-cost");
		await rm(root, { recursive: true, force: true });
		let requests = 0;
		const client = {
			beta: {
				messages: {
					stream: () => {
						requests++;
						const listeners: ((event: unknown, snapshot: unknown) => void)[] =
							[];
						return {
							on: (
								event: string,
								listener: (e: unknown, s: unknown) => void,
							) => {
								if (event === "streamEvent") listeners.push(listener);
							},
							finalMessage: async () => {
								if (requests === 1) {
									return {
										content: [
											{
												type: "tool_use",
												id: "t1",
												name: "read_file",
												input: { path: "app.ts" },
											},
										],
										stop_reason: "tool_use",
										usage: usage(10, 1000, 0, 100),
										model: SONNET,
									};
								}
								// the stream reported the usage of the request, then failed
								for (const listener of listeners) {
									listener(
										{ type: "message_start" },
										{ usage: usage(10, 200, 1000, 0), model: SONNET },
									);
								}
								throw new TypeError("the tool input did not parse");
							},
						};
					},
				},
			},
		} as unknown as Parameters<typeof makeRun>[0];
		const outcome = await makeRun(
			client,
			{ effort: "high", maxTurns: 5 },
			{ side: "baseline", model: SONNET, brief: 2, db: "memory", index: 1 },
			"fails",
			new Budget(100),
			{ root, backoffMs: 1 },
		);
		expect(outcome).toBe("failed: the tool input did not parse");
		const dir = join(root, "baseline/runs/fails");
		const lines = parseTranscript(
			await readFile(join(dir, "transcript.jsonl"), "utf8"),
		);
		expect(lines.at(-1)).toMatchObject({
			role: "assistant",
			error: "the tool input did not parse",
		});
		const report = JSON.parse(await readFile(join(dir, "usage.json"), "utf8"));
		expect(report.usage).toMatchObject({
			requests: 2,
			cacheWrite5mTokens: 1200,
		});
		// 10*2 + 100*10 + 1000*2.5, then 10*2 + 200*2.5 + 1000*0.1
		expect(report.costUsd).toBe(0.00414);
		expect(report.calls).toMatchObject([
			{ tool: "read_file", resultFrom: "delta" },
		]);
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json).toMatchObject({
			error: "the tool input did not parse",
			usage: { requests: 2 },
			costUsd: 0.00414,
		});
		expect(typeof json.aforaVersion).toBe("string");
		await rm(root, { recursive: true, force: true });
	});
});

describe("the backfill of the published runs", () => {
	const sha = (text: string) =>
		new Bun.CryptoHasher("sha256").update(text).digest("hex");
	const text = `${transcript.map((entry) => JSON.stringify(entry)).join("\n")}\n`;

	async function fixture() {
		const dir = await mkdtemp(join(tmpdir(), "afora-backfill-"));
		const root = join(dir, "repo");
		const transcripts = join(dir, "transcripts");
		const name = "2030-01-01T00-00-00-m-b2-memory-1";
		await mkdir(join(root, "runs", name), { recursive: true });
		await mkdir(join(transcripts, "transcripts-m/runs", name), {
			recursive: true,
		});
		await writeFile(
			join(transcripts, "transcripts-m/runs", name, "transcript.jsonl"),
			text,
		);
		const evaluation = {
			asset: "a.tar.gz",
			sha256: "0",
			prefixes: ["2030-01-01T"],
			runs: 1,
			aforaVersion: "9.9.9",
		};
		return { dir, root, transcripts, name, evaluation };
	}

	test("writes usage, cost and version once every transcript is the one its run names", async () => {
		const { dir, root, transcripts, name, evaluation } = await fixture();
		try {
			const run = {
				brief: 2,
				model: SONNET,
				scripted: true,
				transcriptSha256: sha(text),
			};
			await writeFile(
				join(root, "runs", name, "run.json"),
				JSON.stringify(run),
			);
			const result = await backfill(evaluation, transcripts, root);
			expect(result).toMatchObject({ runs: 1, costUsd: 0.00571 });
			const json = JSON.parse(
				await readFile(join(root, "runs", name, "run.json"), "utf8"),
			);
			expect(json).toEqual({
				...run,
				aforaVersion: "9.9.9",
				usage: expect.objectContaining({ requests: 3 }),
				costUsd: 0.00571,
			});
			expect((await readdir(join(root, "runs", name))).sort()).toEqual([
				"run.json",
				"usage.json",
			]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("writes nothing when a transcript is not the one its run names", async () => {
		const { dir, root, transcripts, name, evaluation } = await fixture();
		try {
			const run = JSON.stringify({
				brief: 2,
				model: SONNET,
				transcriptSha256: sha("other"),
			});
			await writeFile(join(root, "runs", name, "run.json"), run);
			await expect(backfill(evaluation, transcripts, root)).rejects.toThrow(
				"SHA-256",
			);
			expect(await readFile(join(root, "runs", name, "run.json"), "utf8")).toBe(
				run,
			);
			await expect(
				backfill({ ...evaluation, runs: 2 }, transcripts, root),
			).rejects.toThrow("Expected 2 runs");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("refuses an asset that is not the published one, and a directory inside the example", async () => {
		const { dir, evaluation } = await fixture();
		try {
			const asset = join(dir, "a.tar.gz");
			await writeFile(asset, "not the asset");
			await expect(
				fetchTranscripts("2030-01-01", evaluation, join(dir, "x"), asset),
			).rejects.toThrow("not the published");
			await expect(
				fetchTranscripts("2030-01-01", evaluation, resolve(".tmp/x"), asset),
			).rejects.toThrow("outside the example");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("extracts an archive of files and directories only: a link member is refused", async () => {
		const { dir, evaluation } = await fixture();
		try {
			const src = join(dir, "src");
			await mkdir(join(src, "runs"), { recursive: true });
			await writeFile(join(src, "runs/transcript.jsonl"), "{}\n");
			const archive = async (name: string) => {
				const file = join(dir, name);
				await Bun.$`tar -czf ${file} -C ${src} runs`.quiet();
				const sha256 = new Bun.CryptoHasher("sha256")
					.update(await readFile(file))
					.digest("hex");
				return { file, evaluation: { ...evaluation, sha256 } };
			};
			const safe = await archive("safe.tar.gz");
			const target = await fetchTranscripts(
				"2030-01-01",
				safe.evaluation,
				join(dir, "safe"),
				safe.file,
			);
			expect(
				await readFile(join(target, "runs/transcript.jsonl"), "utf8"),
			).toBe("{}\n");
			// a symbolic link, then a file written through it, would land outside
			await Bun.$`ln -s /tmp ${join(src, "runs/out")}`.quiet();
			const linked = await archive("linked.tar.gz");
			await expect(
				fetchTranscripts(
					"2030-01-01",
					linked.evaluation,
					join(dir, "linked"),
					linked.file,
				),
			).rejects.toThrow("unsafe member runs/out");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
		// the long listing of GNU tar and of bsdtar start with the kind of the member
		expect(
			unsafeMember(
				"a/\na/b\n",
				"drwxr-xr-x u/g 0 2026-12-15 10:00 a/\n-rw-r--r-- u/g 3 2026-12-15 10:00 a/b\n",
			),
		).toBe(undefined);
		expect(
			unsafeMember(
				"a\nb\n",
				"hrw-r--r--  0 u g 0 Dec 15 10:00 a link to b\n-rw-r--r--  0 u g 3 Dec 15 10:00 b\n",
			),
		).toBe("a");
		expect(unsafeMember("../a\n", "-rw-r--r-- u/g 3 x ../a\n")).toBe("../a");
		expect(unsafeMember("/a\n", "-rw-r--r-- u/g 3 x /a\n")).toBe("/a");
		expect(unsafeMember("a\nb\n", "-rw a\n")).toBe("(the listings disagree)");
	});

	test("the committed runs give the measured cost of each evaluation, and name their version of afora", async () => {
		const totals: Record<string, number> = {};
		for (const [date, evaluation] of Object.entries(EVALUATIONS)) {
			let total = 0;
			let runs = 0;
			for (const side of ["runs", "baseline/runs"]) {
				for (const name of await readdir(side)) {
					if (!evaluation.prefixes.some((p) => name.startsWith(p))) continue;
					const json = JSON.parse(
						await readFile(join(side, name, "run.json"), "utf8"),
					);
					expect(json.aforaVersion).toBe(evaluation.aforaVersion);
					expect(typeof json.costUsd).toBe("number");
					total += json.costUsd;
					runs++;
				}
			}
			expect(runs).toBe(evaluation.runs);
			totals[date] = Math.round(total * 100) / 100;
		}
		// the figures README.md gives
		expect(totals).toEqual({
			"2026-12-14": 20.43,
			"2026-12-15": 12.03,
			"2026-12-15-baseline": 3.16,
		});
	});
});
