import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpSession } from "../scripts/mcp.ts";

/**
 * The `contract` context (--context contract, #467): the agent compiles the
 * route table of the brief with afora_from_contract and writes the draft.
 */

/** The route table of a brief, as an agent copies it; the whole text when it has none. */
export function tableOf(brief: string): string {
	const rows = brief.split("\n").filter((line) => line.startsWith("|"));
	return rows.length > 0 ? rows.join("\n") : brief;
}

/** The arguments of the afora_spec_upsert that writes a draft, its open questions answered with `answers`, else their first option. */
export function upsertOfDraft(
	result: string,
	answers: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
	const { draft, questions = [] } = JSON.parse(result) as {
		draft: string;
		questions?: { id: string; default?: string }[];
	};
	const open = questions
		.filter((question) => question.default === undefined)
		.map(({ id }) => [id, answers[id] ?? "a"] as const);
	return {
		draft,
		...(open.length > 0 ? { answers: Object.fromEntries(open) } : {}),
		generate: true,
	};
}

/** The tool a contract run starts with. */
export const CONTRACT_TOOL = "afora_from_contract";

/** The keys of afora_spec_upsert that only a draft of it takes. */
const DRAFT_KEYS = ["draft", "answers", "upserts", "replace"];

/** A text of the server without what it says of the tool: a sentence that names it is left out. */
export const withoutContractText = (text: string): string =>
	text
		.replace(/, or writes the `draft` of afora_from_contract/g, "")
		.replace(
			/From a brief with HTTP routes, call afora_from_contract with them\. Else read/g,
			"Read",
		);

/**
 * The server as the contexts before #467 knew it: no afora_from_contract, in
 * the list of tools, in a description or in a result, so that a `contract`
 * run is measured against a `lean` one that could not take it. `cold` and
 * `contract` keep the real server.
 */
export function withoutContract(mcp: McpSession): McpSession {
	const client = new Proxy(mcp.client, {
		get(target, key, receiver) {
			if (key !== "listTools") return Reflect.get(target, key, receiver);
			return async (...args: Parameters<Client["listTools"]>) => {
				const listed = await target.listTools(...args);
				return {
					...listed,
					tools: listed.tools
						.filter(({ name }) => name !== CONTRACT_TOOL)
						.map((tool) => {
							const properties = {
								...(tool.inputSchema.properties ?? {}),
							} as Record<string, unknown>;
							if (tool.name === "afora_spec_upsert") {
								for (const key of DRAFT_KEYS) delete properties[key];
							}
							return {
								...tool,
								description: withoutContractText(tool.description ?? ""),
								inputSchema: { ...tool.inputSchema, properties },
							};
						}),
				};
			};
		},
	});
	return {
		client,
		async callTool(name, args) {
			if (name === CONTRACT_TOOL) {
				return { isError: true, text: `Unknown tool "${name}".` };
			}
			const result = await mcp.callTool(name, args);
			return { ...result, text: withoutContractText(result.text) };
		},
		readResource: async (uri) =>
			withoutContractText(await mcp.readResource(uri)),
		close: () => mcp.close(),
	};
}

/** Whether a run called afora_from_contract, from its tool-calls.json. */
export async function calledContract(dir: string): Promise<boolean> {
	const file = Bun.file(`${dir}/tool-calls.json`);
	if (!(await file.exists())) return false;
	const calls = (await file.json()) as { tool?: string }[];
	return calls.some(({ tool }) => tool === CONTRACT_TOOL);
}
