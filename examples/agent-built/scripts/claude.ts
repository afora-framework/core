import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { CURRENT_HARNESS } from "../eval/harness.ts";
import { CURRENT_CHECKS } from "../eval/invariants.ts";
import type { Context } from "./context.ts";
import { USAGE_FILE, type Usage, type UsageReport } from "./usage.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_EFFORT = "high";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelOptions {
	readonly model: string;
	readonly effort: Effort;
}

/** `--model` / `AFORA_EVAL_MODEL`, `--effort` / `AFORA_EVAL_EFFORT`. */
export function modelOptions(values: {
	model?: string;
	effort?: string;
}): ModelOptions {
	const effort = (values.effort ??
		process.env.AFORA_EVAL_EFFORT ??
		DEFAULT_EFFORT) as Effort;
	if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) {
		throw new Error(`Unknown effort "${effort}".`);
	}
	return {
		model: values.model ?? process.env.AFORA_EVAL_MODEL ?? DEFAULT_MODEL,
		effort,
	};
}

/** What names a model of OpenRouter in `--models`: `openrouter:<vendor>/<model>`. */
export const OPENROUTER_PREFIX = "openrouter:";

export const isOpenRouter = (model: string): boolean =>
	model.startsWith(OPENROUTER_PREFIX);

/**
 * The credentials of the Claude API and of OpenRouter, read once:
 * ANTHROPIC_API_KEY, or the file ANTHROPIC_API_KEY_FILE names, or
 * ANTHROPIC_AUTH_TOKEN; ANTHROPIC_BASE_URL when set; OPENROUTER_API_KEY, or
 * the file OPENROUTER_API_KEY_FILE names. Each file is removed, as the
 * workflow gives it, and every ANTHROPIC_* and OPENROUTER_* variable is then
 * taken out of process.env, so that no process started afterwards (the tools
 * of a run, the MCP server's tsc and extract, the evaluation) inherits one:
 * they run code written by a model.
 */
export function takeCredentials(
	env: Record<string, string | undefined> = process.env,
): {
	apiKey?: string;
	authToken?: string;
	baseURL?: string;
	openRouterKey?: string;
} {
	const keyOf = (name: string): string | undefined => {
		const file = env[`${name}_FILE`];
		try {
			return (
				env[name] ||
				(file ? readFileSync(file, "utf8").trim() : "") ||
				undefined
			);
		} finally {
			if (file) rmSync(file, { force: true });
		}
	};
	const apiKey = keyOf("ANTHROPIC_API_KEY");
	const openRouterKey = keyOf("OPENROUTER_API_KEY");
	const authToken = env.ANTHROPIC_AUTH_TOKEN || undefined;
	const baseURL = env.ANTHROPIC_BASE_URL || undefined;
	for (const key of Object.keys(env)) {
		if (key.startsWith("ANTHROPIC_") || key.startsWith("OPENROUTER_")) {
			delete env[key];
		}
	}
	return {
		...(apiKey ? { apiKey } : {}),
		...(authToken ? { authToken } : {}),
		...(baseURL ? { baseURL } : {}),
		...(openRouterKey ? { openRouterKey } : {}),
	};
}

/** The secrets taken, to look for in what the runs wrote (scripts/eval.ts). */
let secretsInUse: readonly string[] = [];
export const usedSecrets = (): readonly string[] => secretsInUse;

/** The models a script is to call, and how OpenRouter's are reached. */
export interface Providers {
	readonly models: readonly string[];
	readonly openRouter: (key: string) => Anthropic;
}

/**
 * A client, or a clear exit when a key the models need is not there: the
 * scripts never pretend to have run a model. The credentials leave
 * process.env (takeCredentials). With no `providers`, the Claude API.
 */
export function clientOrExit(script: string, providers?: Providers): Anthropic {
	const credentials = takeCredentials();
	const { apiKey, authToken, openRouterKey } = credentials;
	secretsInUse = [apiKey, authToken, openRouterKey].filter(
		(secret) => secret !== undefined,
	);
	const models = providers?.models ?? [];
	const others = models.filter(isOpenRouter).length;

	let anthropic: Anthropic | undefined;
	if (models.length === 0 || others < models.length) {
		if (!apiKey && !authToken) {
			console.error(
				`${script}: ANTHROPIC_API_KEY is not set, so no model can be called and nothing was run.\n` +
					"Set it (or ANTHROPIC_API_KEY_FILE, or ANTHROPIC_AUTH_TOKEN) and run again. The committed runs are listed in README.md.",
			);
			process.exit(1);
		}
		anthropic = new Anthropic({
			apiKey: apiKey ?? null,
			authToken: authToken ?? null,
			...(credentials.baseURL ? { baseURL: credentials.baseURL } : {}),
		});
	}
	if (others === 0 || !providers) return anthropic as Anthropic;

	// a header would refuse anything else, with the key in its message
	if (!openRouterKey || !/^[\x21-\x7e]+$/.test(openRouterKey)) {
		console.error(
			`${script}: OPENROUTER_API_KEY is not set (or is not a key), so no openrouter: model can be called and nothing was run.\n` +
				"Set it (or OPENROUTER_API_KEY_FILE) and run again.",
		);
		process.exit(1);
	}
	const openRouter = providers.openRouter(openRouterKey);
	if (!anthropic) return openRouter;
	const claude = anthropic;
	const stream = (params: Anthropic.Beta.MessageCreateParamsNonStreaming) =>
		(isOpenRouter(params.model) ? openRouter : claude).beta.messages.stream(
			params,
		);
	// only what the scripts call
	return { beta: { messages: { stream } } } as unknown as Anthropic;
}

/** The parameters every request of the scripts shares. */
export function baseParams(options: ModelOptions) {
	return {
		model: options.model,
		max_tokens: 64000,
		thinking: { type: "adaptive" as const },
		output_config: { effort: options.effort },
		// a refusal is answered again by the model the API picks for its category
		betas: ["server-side-fallback-2026-07-01"],
		fallbacks: "default" as const,
		cache_control: { type: "ephemeral" as const },
	};
}

/** The stamp of the runs of one invocation: `2026-11-10T21-04-05`. */
export const stampOf = (now = new Date()): string =>
	now.toISOString().slice(0, 19).replaceAll(":", "-");

/** A directory name for the runs of one invocation: `2026-11-10T21-04-05-1`. */
export function runNames(count: number, now = new Date()): string[] {
	const stamp = stampOf(now);
	return Array.from({ length: count }, (_, index) => `${stamp}-${index + 1}`);
}

/** What a scripted run records in its `run.json`. */
export interface ScriptedRunJson {
	readonly brief: number;
	readonly db: string;
	readonly model: string;
	readonly effort: string;
	/** Why the model stopped (afora runs), or why no app was written (baselines). */
	readonly stop?: string;
	/** What an afora run was given in its prompt: the guide and the catalog (`full`), the guide (`lean`), the guide in code mode (`code`), nothing but the server's instructions (`cold`), or those and a few lines (`contract`). */
	readonly context?: Context;
	/** A cold run: the first tool of the server's list, the one it is to start with (eval/cold.ts). */
	readonly entryTool?: string;
	/** A cold run: whether it called the entry tool before any `afora_docs` call, from every tool_use of the run (scripts/loop.ts). */
	readonly cheapPath?: boolean;
	/** The tool inputs of the run that did not parse (harness 2). */
	readonly unparsedInputs?: number;
	/** Whether the run called afora_from_contract (#467); only `cold` and `contract` are offered it. */
	readonly contractTool?: boolean;
	/** When the making of the run started and finished, as ISO times. */
	readonly startedAt?: string;
	readonly finishedAt?: string;
	/** A code mode run: its executions, the calls their code made, and the code mode problems by type. */
	readonly codeMode?: {
		readonly executions: number;
		readonly innerCalls: number;
		readonly problems: Readonly<Record<string, number>>;
	};
	/** From brief 6: whether the run could use formulas. */
	readonly formulas?: "on" | "off";
	/** From brief 6: the formulas of the spec the run ended with. */
	readonly formulasUsed?: readonly string[];
	/** The budget was spent before the run ended (scripts/budget.ts): it is in no rate. */
	readonly budgetStop?: true;
	/** Why the run failed while it was made: it fails every invariant (eval/run.ts). */
	readonly error?: string;
}

/**
 * The version of afora the runs are made with: the version of `@afora/core`
 * in the package.json of the checkout. Between two releases, on `dev`, it is
 * the last one released; AFORA_EVAL_VERSION names the release the runs are
 * made for instead (the release candidate measured on `dev` before its
 * version bump), and must be a version (`27.1.0-rc.1`).
 */
export function aforaVersion(
	file = resolve(import.meta.dir, "../../../package.json"),
	label = process.env.AFORA_EVAL_VERSION,
): string | undefined {
	if (label) {
		if (!VERSION.test(label)) {
			throw new Error(
				`AFORA_EVAL_VERSION is not a version (like 27.1.0-rc.1): ${JSON.stringify(label)}`,
			);
		}
		return label;
	}
	return packageVersion(file);
}

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

/** The version of `@afora/core` in `file`, or undefined. */
export function packageVersion(file: string): string | undefined {
	try {
		const json = JSON.parse(readFileSync(file, "utf8")) as {
			name?: unknown;
			version?: unknown;
		};
		return json.name === "@afora/core" && typeof json.version === "string"
			? json.version
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * `{ usage, costUsd }` from the usage.json of a run (scripts/usage.ts), or
 * nothing when it has none: what goes into its run.json.
 */
export async function usageFields(
	dir: string,
): Promise<{ usage?: Usage; costUsd?: number }> {
	const file = join(dir, USAGE_FILE);
	if (!existsSync(file)) return {};
	const report = JSON.parse(await readFile(file, "utf8")) as UsageReport;
	return {
		usage: report.usage,
		...(report.costUsd !== undefined ? { costUsd: report.costUsd } : {}),
	};
}

/** The SHA-256 of the run's transcript.jsonl, or undefined when it has none. */
export async function transcriptSha256(
	dir: string,
): Promise<string | undefined> {
	const file = join(dir, "transcript.jsonl");
	if (!existsSync(file)) return undefined;
	return new Bun.CryptoHasher("sha256")
		.update(await readFile(file))
		.digest("hex");
}

/**
 * Whether the server of the runs repairs specs, found in the code of the
 * checkout and not from a version number: `@afora/codegen` exports
 * `repairSpec`. The replay of a run reads it from run.json (`"repairs"`).
 */
export async function serverRepairs(
	load: () => Promise<Record<string, unknown>> = () => import("@afora/codegen"),
): Promise<boolean> {
	try {
		return typeof (await load()).repairSpec === "function";
	} catch {
		return false;
	}
}

/** The commit of the checkout, or undefined (no git, not a checkout). */
export function checkoutCommit(): string | undefined {
	try {
		const out = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
			cwd: import.meta.dir,
			stdout: "pipe",
			stderr: "ignore",
		});
		const sha = out.stdout.toString().trim();
		return out.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Writes `run.json` of a scripted run: `"scripted": true`, how it was made,
 * the version of the checks it is scored with (the current one) and of afora
 * it was made with, and, once the run has a usage.json, the usage summed over
 * its requests and its estimated cost (`costUsd`).
 */
export async function writeRunJson(
	dir: string,
	run: ScriptedRunJson,
): Promise<void> {
	const {
		brief,
		db,
		model,
		effort,
		stop,
		context,
		entryTool,
		cheapPath,
		unparsedInputs,
		contractTool,
		startedAt,
		finishedAt,
		codeMode,
		error,
		budgetStop,
		formulas,
		formulasUsed,
	} = run;
	// the transcript can be too large for git: run.json keeps its hash, so a
	// transcript kept elsewhere (a workflow artifact, a release asset) can be checked
	const sha = await transcriptSha256(dir);
	const version = aforaVersion();
	// a run labelled with AFORA_EVAL_VERSION keeps the version of its checkout too
	const checkout = packageVersion(
		resolve(import.meta.dir, "../../../package.json"),
	);
	const labelled =
		version && checkout && version !== checkout
			? { checkoutVersion: checkout }
			: {};
	const commit = checkoutCommit();
	// OpenRouter takes no effort here, and says itself what each request cost
	const other = isOpenRouter(model)
		? { provider: "openrouter", costSource: "provider" }
		: undefined;
	await writeFile(
		join(dir, "run.json"),
		`${JSON.stringify({ brief, db, checks: CURRENT_CHECKS, harness: CURRENT_HARNESS, model, effort: other ? "provider-default" : effort, ...other, scripted: true, ...(version ? { aforaVersion: version } : {}), ...labelled, ...(commit ? { commit } : {}), repairs: await serverRepairs(), ...(context ? { context } : {}), ...(formulas ? { formulas } : {}), ...(formulasUsed ? { formulasUsed } : {}), ...(entryTool ? { entryTool } : {}), ...(cheapPath !== undefined ? { cheapPath } : {}), ...(unparsedInputs ? { unparsedInputs } : {}), ...(contractTool !== undefined ? { contractTool } : {}), ...(startedAt ? { startedAt } : {}), ...(finishedAt ? { finishedAt } : {}), ...(stop ? { stop } : {}), ...(codeMode ? { codeMode } : {}), ...(budgetStop ? { budgetStop } : {}), ...(error ? { error } : {}), ...(sha ? { transcriptSha256: sha } : {}), ...(await usageFields(dir)) })}\n`,
	);
}
