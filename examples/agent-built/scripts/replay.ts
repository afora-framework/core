/**
 * Replays the tool calls of a run through the afora MCP server into a fresh
 * directory: what the agent did, without the agent. The result is the
 * afora.json and src/domain the run produced, byte for byte.
 *
 *   bun scripts/replay.ts runs/claude-code-1/tool-calls.json .tmp/replayed
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
	connectMcp,
	type McpSession,
	type RecordedCall,
	type ToolResult,
} from "./mcp.ts";
import { type Db, writeDbModule } from "./storage.ts";

export interface ReplayOptions {
	/** Run tsc after each `afora_generate`, as the agent did. Off by default: it does not change the files. */
	readonly typecheck?: boolean;
	/** The database of the run: `sqlite` writes the harness's src/db.ts and offers the drizzle provider. */
	readonly db?: Db;
	/**
	 * Whether the server of the run repaired a spec as it wrote it (27.2 and
	 * later). Off by default: a whole spec that does not validate as sent was
	 * refused in the run, so it is only validated here and nothing is written.
	 */
	readonly repairs?: boolean;
	/** Called with each call and its result, in order. */
	readonly onResult?: (call: RecordedCall, result: ToolResult) => void;
}

export async function readCalls(file: string): Promise<RecordedCall[]> {
	return JSON.parse(await readFile(file, "utf8")) as RecordedCall[];
}

/** Whether a server of this version of afora repairs the specs it writes: 27.2 and later. */
export function repairsSpecs(version: string | undefined): boolean {
	const [major = 0, minor = 0] = (version ?? "").split(".").map(Number);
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
	const mcp = await connectMcp(dir, db);
	try {
		for (const [index, call] of calls.entries()) {
			if ("resource" in call) continue; // reading changes nothing
			const args =
				call.tool === "afora_generate" && options.typecheck !== true
					? { ...call.arguments, typecheck: false }
					: call.arguments;
			const refused =
				call.tool === "afora_spec_write" &&
				options.repairs !== true &&
				(await refusal(mcp, args));
			const result = refused || (await mcp.callTool(call.tool, args));
			options.onResult?.(call, result);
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
	await replay(await readCalls(resolve(file)), resolve(out));
	console.log(`Replayed ${file} into ${out}.`);
}
