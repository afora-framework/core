import {
	catalog,
	type EventPolicyCatalogEntry,
	type ProviderCatalogEntry,
	printed,
	type ServiceCatalogEntry,
	type StageCatalogEntry,
	specSchema,
} from "@afora/codegen";
import type { FormulaCatalogEntry } from "@afora/core/experimental";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
	CallToolRequestSchema,
	ListResourcesRequestSchema,
	ListToolsRequestSchema,
	ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { cardList } from "./docs";
import { ToolError } from "./extract";
import { guideOf } from "./guide";
import { instructionsOf } from "./instructions";
import { servePrompts } from "./prompts";
import { retrievalOf } from "./search-models";
import { openProject, type Project } from "./spec-file";
import { renderResult } from "./text-result";
import { toolsOf } from "./tools";

export interface ServerOptions {
	/** The project directory; every write stays inside it. The current directory by default. */
	readonly project?: string;
	/** `src/app.ts#App`: an application to extract the spec from when there is no afora.json. */
	readonly app?: string;
	/** External providers the spec's `provider.use` may name; `inMemory` is built in. */
	readonly providers?: readonly ProviderCatalogEntry[];
	/** External stages an output's `pipe` may name; `select` and `openapi` are built in. */
	readonly stages?: readonly StageCatalogEntry[];
	/** External event policies a command's `events` may name; `publishEvents` is built in. */
	readonly policies?: readonly EventPolicyCatalogEntry[];
	/** The service builders a spec's `services.<name>.use` may name; none is built in. */
	readonly services?: readonly ServiceCatalogEntry[];
	/** The formulas of packages an entity may list, as `formulaEntriesOf` gives them; those of `@afora/core` are built in. @experimental */
	readonly formulas?: readonly FormulaCatalogEntry[];
	/**
	 * A module, by its path from the project, that gives the embedder of
	 * `@afora/rag` `afora_search` ranks by meaning with: by default, or as
	 * `embedder`, an object or a function that gives one. Without it the search
	 * ranks by words. @experimental
	 */
	readonly embedder?: string;
	/** The same for the vector store of the index of the project (`vectorStore`); it needs `embedder`. @experimental */
	readonly vectorStore?: string;
	/**
	 * Whether the catalogs the packages of the project declare in the
	 * `"afora"` field of their package.json are read (again on each call),
	 * the catalogs above adding to them. `true` by default.
	 */
	readonly discover?: boolean;
	/**
	 * Whether the server has `afora_probe`, which generates the application of
	 * afora.json, runs it in memory in a Bun subprocess and calls it. `false`
	 * by default.
	 */
	readonly probe?: boolean;
}

const RESOURCES = [
	{
		uri: "afora://spec/schema",
		name: "afora.json JSON Schema",
		description: "The JSON Schema of afora.json (version 1).",
		mimeType: "application/json",
		read: () => JSON.stringify(specSchema),
	},
	{
		uri: "afora://catalog",
		name: "afora catalog",
		description:
			"Std properties and their `with` options, record plugins, reserved keys and repository rules, read from @afora/core.",
		mimeType: "application/json",
		// Every agent that reads it pays for it: a formula is its name here, and
		// `afora_catalog` says what each one is.
		read: () =>
			JSON.stringify({
				...catalog(),
				formulas: catalog().formulas.map(({ name }) => name),
			}),
	},
	{
		uri: "afora://spec/guide",
		name: "afora.json guide",
		description:
			"A short guide to writing afora.json: workflow, shape, fields and the rules the validator enforces.",
		mimeType: "text/markdown",
		read: () => guideOf(cardList()),
	},
] as const;

/** The project of `options`, opened: what `createServer` and `authoringTools` work on. */
export async function projectOf(options: ServerOptions): Promise<Project> {
	if (options.vectorStore !== undefined && options.embedder === undefined) {
		throw new Error("--vector-store keeps vectors: give --embedder too.");
	}
	const project = await openProject(
		options.project ?? process.cwd(),
		options.app,
		options.providers,
		options.stages,
		options.policies,
		options.services,
		options.discover ?? true,
		options.formulas,
	);
	const retrieval = retrievalOf(project.root, options);
	return retrieval ? { ...project, retrieval } : project;
}

/**
 * An MCP server for the project: tools to read, edit, validate and generate
 * its afora.json, and resources with the schema, the catalog and a guide.
 * Connect it to any transport.
 */
export async function createServer(
	options: ServerOptions = {},
): Promise<Server> {
	const project = await projectOf(options);
	const tools = toolsOf(options);
	const server = new Server(
		{ name: "afora", version: "0.0.1" },
		{
			capabilities: { tools: {}, resources: {}, prompts: {} },
			instructions: instructionsOf(project.app !== undefined),
		},
	);

	servePrompts(server, project.app !== undefined);

	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: tools.map((tool) => ({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.inputSchema as { type: "object" },
			...(tool.outputSchema
				? { outputSchema: tool.outputSchema as { type: "object" } }
				: {}),
			annotations: {
				readOnlyHint: tool.readOnly,
				destructiveHint: false,
				openWorldHint: false,
			},
		})),
	}));

	server.setRequestHandler(
		CallToolRequestSchema,
		async (request, { signal }) => {
			const tool = tools.find(
				(candidate) => candidate.name === request.params.name,
			);
			if (!tool) {
				return {
					isError: true,
					content: [
						{ type: "text", text: `Unknown tool "${request.params.name}".` },
					],
				};
			}
			try {
				const result = await tool.handle(
					(request.params.arguments ?? {}) as Record<string, unknown>,
					{ ...project, signal },
				);
				return {
					content: [{ type: "text", text: renderResult(result) }],
					...(tool.outputSchema
						? { structuredContent: result as Record<string, unknown> }
						: {}),
				};
			} catch (error) {
				const message =
					error instanceof ToolError || error instanceof Error
						? error.message
						: String(error);
				return {
					isError: true,
					content: [{ type: "text", text: printed(message) }],
				};
			}
		},
	);

	server.setRequestHandler(ListResourcesRequestSchema, async () => ({
		resources: RESOURCES.map(({ uri, name, description, mimeType }) => ({
			uri,
			name,
			description,
			mimeType,
		})),
	}));

	server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
		const resource = RESOURCES.find(
			(candidate) => candidate.uri === request.params.uri,
		);
		if (!resource) throw new Error(`Unknown resource ${request.params.uri}.`);
		return {
			contents: [
				{
					uri: resource.uri,
					mimeType: resource.mimeType,
					text: resource.read(),
				},
			],
		};
	});

	return server;
}
