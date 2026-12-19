import { AGENT_STEPS } from "@afora/codegen";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
	ErrorCode,
	GetPromptRequestSchema,
	ListPromptsRequestSchema,
	McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { CODE_PROJECT } from "./instructions";

/** A prompt of the server: what a person picks in a client that lists prompts. */
interface Prompt {
	readonly name: string;
	readonly description: string;
	/** Its one argument, optional: a client may not ask for it. */
	readonly argument: { readonly name: string; readonly description: string };
	/** What is asked of the agent, with the argument and without it. */
	readonly ask: (given: string) => string;
	readonly askFirst: string;
	/** The steps of `AGENT_STEPS` it needs, in a project described by a spec. */
	readonly steps: readonly (keyof typeof AGENT_STEPS)[];
}

const PROMPTS: readonly Prompt[] = [
	{
		name: "afora:new",
		description: "Build a new application with afora.",
		argument: {
			name: "application",
			description:
				"What it does, in terms of its domain: who uses it, what it keeps, the routes.",
		},
		ask: (given) => `Build this application with afora: ${given}`,
		askFirst:
			"Build a new application with afora. Ask me what it does before you write anything.",
		steps: ["what", "create", "refused", "docs", "finish"],
	},
	{
		name: "afora:change",
		description: "Change the afora application of this project.",
		argument: {
			name: "change",
			description: "What should be different, in terms of the domain.",
		},
		ask: (given) => `Change the afora application of this project: ${given}`,
		askFirst:
			"Change the afora application of this project. Ask me what should be different before you write anything.",
		steps: ["what", "change", "refused", "docs", "finish"],
	},
];

/** The text of `prompt`: what is asked, then how, in the lines of the instructions. */
function textOf(prompt: Prompt, given: string, app: boolean): string {
	const how = app
		? [CODE_PROJECT, AGENT_STEPS.docs, AGENT_STEPS.finish]
		: prompt.steps.map((step) => AGENT_STEPS[step]);
	return [
		given === "" ? prompt.askFirst : prompt.ask(given),
		"",
		...how.map((line) => `- ${line}`),
	].join("\n");
}

/**
 * Serves the prompts `afora:new` and `afora:change`, which clients that list
 * prompts show as commands. `app` is for a server started with `--app`.
 */
export function servePrompts(server: Server, app: boolean): void {
	server.setRequestHandler(ListPromptsRequestSchema, async () => ({
		prompts: PROMPTS.map(({ name, description, argument }) => ({
			name,
			description,
			arguments: [{ ...argument, required: false }],
		})),
	}));
	server.setRequestHandler(GetPromptRequestSchema, async ({ params }) => {
		const prompt = PROMPTS.find(({ name }) => name === params.name);
		if (!prompt) {
			throw new McpError(
				ErrorCode.InvalidParams,
				`Unknown prompt "${params.name}".`,
			);
		}
		const given = params.arguments?.[prompt.argument.name]?.trim() ?? "";
		return {
			description: prompt.description,
			messages: [
				{
					role: "user",
					content: { type: "text", text: textOf(prompt, given, app) },
				},
			],
		};
	});
}
