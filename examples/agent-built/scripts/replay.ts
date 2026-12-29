/**
 * Replays the tool calls of a run through the afora MCP server into a fresh
 * directory: what the agent did, without the agent. The result is the
 * afora.json and src/domain the run produced, byte for byte.
 *
 *   bun scripts/replay.ts runs/claude-code-1/tool-calls.json .tmp/replayed
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type FormulasVariant, withoutFormulas } from "../eval/contract.ts";
import { type BriefVersion, isBriefVersion } from "../eval/invariants.ts";
import {
	connectMcp,
	type McpSession,
	type RecordedCall,
	type ToolResult,
} from "./mcp.ts";
import { copyStart } from "./start.ts";
import { type Db, writeDbModule } from "./storage.ts";

export interface ReplayOptions {
	/** Run tsc after each `afora_generate`, as the agent did. Off by default: it does not change the files. */
	readonly typecheck?: boolean;
	/** The database of the run: `sqlite` writes the harness's src/db.ts and offers the drizzle provider. */
	readonly db?: Db;
	/** The brief of the run: the replay starts from the application it started from, if any. */
	readonly brief?: BriefVersion;
	/**
	 * Whether the server of the run repaired a spec as it wrote it (27.2 and
	 * later). Off by default: a whole spec that does not validate as sent was
	 * refused in the run, so it is only validated here and nothing is written.
	 * That covers the root afora.json written whole; any other write (one
	 * declaration, or a spec the root extends) that is repaired throws.
	 */
	readonly repairs?: boolean;
	/** The variant of the run: `off` refuses formulas, as the server of the run did. */
	readonly formulas?: FormulasVariant;
	/** Called with each call and its result, in order. */
	readonly onResult?: (call: RecordedCall, result: ToolResult) => void;
}

export async function readCalls(file: string): Promise<RecordedCall[]> {
	return JSON.parse(await readFile(file, "utf8")) as RecordedCall[];
}

/**
 * Whether the server of a run repaired the specs it wrote, from its
 * `run.json`: what `repairs` says, else whether its version of afora does
 * (27.2 and later; a run that names none is older).
 */
export function repairsOf(run: {
	readonly repairs?: unknown;
	readonly aforaVersion?: unknown;
}): boolean {
	if (typeof run.repairs === "boolean") return run.repairs;
	const [major = 0, minor = 0] = String(run.aforaVersion ?? "")
		.split(".")
		.map(Number);
	return major > 27 || (major === 27 && minor >= 2);
}

/** The issues of a whole spec a server without repairs refuses, as a result; `undefined` when it writes it. */
async function refusal(
	mcp: McpSession,
	{ spec }: Record<string, unknown>,
): Promise<ToolResult | undefined> {
	const result = await mcp.callTool("afora_spec_validate", { spec });
	return !result.isError && JSON.parse(result.text).valid === false
		? result
		: undefined;
}

/** Whether a tool that writes a spec repaired it. */
const repairedIt = (call: { tool: string }, result: ToolResult): boolean =>
	call.tool.startsWith("afora_spec_") &&
	!result.isError &&
	Object.hasOwn(JSON.parse(result.text), "repaired");

/**
 * Replays `calls` into `dir`, emptied first. Throws when a call fails where
 * the run's call succeeded, or the other way round: the replay is the run.
 */
export async function replay(
	calls: readonly RecordedCall[],
	dir: string,
	options: ReplayOptions = {},
): Promise<void> {
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	const db = options.db ?? "memory";
	if (db === "sqlite") await writeDbModule(dir);
	if (options.brief !== undefined) await copyStart(options.brief, "afora", dir);
	const connected = await connectMcp(dir, db);
	const mcp =
		options.formulas === "off" ? withoutFormulas(connected, dir) : connected;
	try {
		for (const [index, call] of calls.entries()) {
			if ("resource" in call) continue; // reading changes nothing
			const args =
				call.tool === "afora_generate" && options.typecheck !== true
					? { ...call.arguments, typecheck: false }
					: call.arguments;
			const refused =
				call.tool === "afora_spec_write" &&
				call.arguments.path === undefined &&
				options.repairs !== true &&
				(await refusal(mcp, args));
			const result = refused || (await mcp.callTool(call.tool, args));
			options.onResult?.(call, result);
			if (options.repairs !== true && repairedIt(call, result)) {
				throw new Error(
					`Call ${index} (${call.tool}) was repaired on replay, which the server of the run did not do.`,
				);
			}
			if (result.isError !== call.isError) {
				throw new Error(
					`Call ${index} (${call.tool}) ${result.isError ? "failed" : "succeeded"} on replay but ${call.isError ? "failed" : "succeeded"} in the run: ${result.text.slice(0, 500)}`,
				);
			}
		}
	} finally {
		await mcp.close();
	}
}

if (import.meta.main) {
	const [file, out] = Bun.argv.slice(2);
	if (!file || !out) {
		throw new Error("Usage: bun scripts/replay.ts <tool-calls.json> <dir>");
	}
	const meta = join(dirname(resolve(file)), "run.json");
	const run = existsSync(meta) ? JSON.parse(await readFile(meta, "utf8")) : {};
	await replay(await readCalls(resolve(file)), resolve(out), {
		db: run.db === "sqlite" ? "sqlite" : "memory",
		repairs: repairsOf(run),
		...(run.formulas === "off" ? { formulas: "off" as const } : {}),
		...(isBriefVersion(run.brief) ? { brief: run.brief } : {}),
	});
	console.log(`Replayed ${file} into ${out}.`);
}
