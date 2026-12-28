import type { CodeModeSource } from "./code-mode";
import { ToolError } from "./extract";
import { projectOf, type ServerOptions } from "./server";
import type { McpToolResult } from "./sink";
import { toolsOf } from "./tools";

/** The longest text of a tool failure that reaches a caller as `detail`. */
const MAX_DETAIL = 4_000;

const problem = (body: Record<string, unknown>): McpToolResult => ({
	isError: true,
	content: [{ type: "text", text: JSON.stringify(body) }],
});

const failed = (detail: string): McpToolResult =>
	problem({
		type: "urn:afora:mcp:tool-failed",
		title: "ToolFailed",
		status: 400,
		detail: detail.slice(0, MAX_DETAIL),
	});

/**
 * The tools of the authoring server (`createServer`), as a source
 * `codeModeTool` takes: the same tools on the same project, each called
 * directly rather than through the MCP protocol.
 *
 * - A tool answers its result as JSON; a page of the documentation is the
 *   object with its fields and its `text`.
 * - A failure the agent can act on is a 400 problem that carries its text,
 *   up to 4,000 characters. Any other failure is a 500 problem with no
 *   detail.
 * - It authenticates nobody: `codeModeTool` still asks for `extra.principal`
 *   unless its host sets `allowAnonymous`.
 *
 * Experimental: outside the compatibility policy until it is promoted
 * (see `@afora/mcp/experimental`).
 */
export async function authoringTools(
	options: ServerOptions = {},
): Promise<CodeModeSource> {
	const project = await projectOf(options);
	const tools = toolsOf(options);
	return Object.freeze({
		tools: Object.freeze(
			tools.map((tool) =>
				Object.freeze({
					name: tool.name,
					description: tool.description,
					inputSchema: tool.inputSchema,
					// what the code declares the tool answers, as `tools/list` says it
					...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
				}),
			),
		),
		async call(name: string, input: unknown): Promise<McpToolResult> {
			const tool = tools.find((candidate) => candidate.name === name);
			if (!tool) {
				return problem({
					title: "NotFound",
					status: 404,
					detail: "Unknown tool.",
				});
			}
			const args = input ?? {};
			if (typeof args !== "object" || Array.isArray(args)) {
				return failed("The input of a tool must be an object.");
			}
			try {
				const result = await tool.handle(
					args as Record<string, unknown>,
					project,
				);
				return {
					content: [{ type: "text", text: JSON.stringify(result) }],
				};
			} catch (error) {
				return error instanceof ToolError
					? failed(error.message)
					: problem({ title: "InternalError", status: 500 });
			}
		},
	});
}
