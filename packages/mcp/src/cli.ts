import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	type EventPolicyCatalogEntry,
	loadCatalog,
	type ProviderCatalogEntry,
	type ServiceCatalogEntry,
	type StageCatalogEntry,
} from "@afora/codegen";
import type { FormulaCatalogEntry } from "@afora/core/experimental";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, type ServerOptions } from "./server";

/** The usage of `afora-mcp`; `afora mcp` of `@afora/cli` takes the same flags. */
export const USAGE = `afora-mcp: an MCP server (stdio) to build a domain from an afora.json
(the same server is \`afora mcp\` with @afora/cli)

Usage: afora-mcp [--project <dir>] [--app <file.ts#Export>] [--providers <module>] [--stages <module>] [--policies <module>] [--services <module>] [--formulas <module>] [--no-discover] [--probe]
                 [--embedder <module>] [--vector-store <module>]

  --project  the project directory; all writes stay inside it (default: the current directory)
  --app      an application to extract the spec from when the project has no afora.json, e.g. src/app.ts#App
  --providers a module (path from the project) exporting \`providers\` (or a default export): an array of
              { name, module, export } for the providers the spec's "use" may name (inMemory is built in)
  --stages   the same for the stages an output's pipe may name: \`stages\` (or a default export), an array of
              { name, module, export, kind? } (select, openapi and messages are built in)
  --policies the same for the event policies a command may name: \`policies\` (or a default export), an array of
              { name, module, export } (publishEvents is built in)
  --services the same for the service builders a spec's services.<name>.use may name: \`services\` (or a default
              export), an array of { name, module, export, description?, options? }, options being the JSON Schema
              of the builder's options (none is built in)
  --formulas the same for the formulas of packages an entity may list: \`formulas\` (or a default export), an array of
              the entries formulaEntriesOf gives, each with its module (those of @afora/core are built in)
  --no-discover read the catalogs only from the flags: by default, the "afora" field of the package.json of
              each package the project lists in dependencies or devDependencies (and of its own) is read
              again on each call, and the flags add to it, an entry given by flag replacing a discovered one
  --embedder a module (path from the project) that gives an embedder of @afora/rag, by default or as
              \`embedder\`, an object or a function: afora_search then ranks by words and meaning, and keeps
              its index in .afora/rag (as \`afora rag index\`); without it, by words only
  --vector-store the same for the vector store of the index of the project (\`vectorStore\`); needs --embedder
  --probe    adds the tool afora_probe, which runs the application of afora.json in memory (in a Bun subprocess)
              and calls it, to say what does not hold; off by default`;

/** The flags of `afora-mcp`, parsed. */
interface Flags {
	readonly project?: string;
	readonly app?: string;
	readonly providers?: string;
	readonly stages?: string;
	readonly policies?: string;
	readonly services?: string;
	readonly formulas?: string;
	readonly embedder?: string;
	readonly "vector-store"?: string;
	readonly "no-discover"?: boolean;
	readonly probe?: boolean;
}

/**
 * The options of the server the flags ask for: each catalog module loaded
 * from its path resolved against `--project` (the current directory by
 * default). @internal
 */
export async function serverOptionsOf(flags: Flags): Promise<ServerOptions> {
	const from = (path: string | undefined) =>
		path === undefined ? undefined : resolve(flags.project ?? ".", path);
	const providers = await loadCatalog<ProviderCatalogEntry>(
		from(flags.providers),
		"providers",
	);
	const stages = await loadCatalog<StageCatalogEntry>(
		from(flags.stages),
		"stages",
	);
	const policies = await loadCatalog<EventPolicyCatalogEntry>(
		from(flags.policies),
		"policies",
	);
	const services = await loadCatalog<ServiceCatalogEntry>(
		from(flags.services),
		"services",
	);
	const formulas = await loadCatalog<FormulaCatalogEntry>(
		from(flags.formulas),
		"formulas",
	);
	return {
		...(providers ? { providers } : {}),
		...(stages ? { stages } : {}),
		...(policies ? { policies } : {}),
		...(services ? { services } : {}),
		...(formulas ? { formulas } : {}),
		...(flags["no-discover"] ? { discover: false } : {}),
		...(flags.probe ? { probe: true } : {}),
		// loaded by the first search, so that one that fails does not stop the server
		...(flags.embedder ? { embedder: flags.embedder } : {}),
		...(flags["vector-store"] ? { vectorStore: flags["vector-store"] } : {}),
		...(flags.project ? { project: flags.project } : {}),
		...(flags.app ? { app: flags.app } : {}),
	};
}

/** Starts the server on stdio. */
export async function main(argv: string[]): Promise<number> {
	let values: {
		project?: string;
		app?: string;
		providers?: string;
		stages?: string;
		policies?: string;
		services?: string;
		formulas?: string;
		embedder?: string;
		"vector-store"?: string;
		"no-discover"?: boolean;
		probe?: boolean;
		help?: boolean;
	};
	try {
		({ values } = parseArgs({
			args: argv,
			options: {
				project: { type: "string" },
				app: { type: "string" },
				providers: { type: "string" },
				stages: { type: "string" },
				policies: { type: "string" },
				services: { type: "string" },
				formulas: { type: "string" },
				embedder: { type: "string" },
				"vector-store": { type: "string" },
				"no-discover": { type: "boolean" },
				probe: { type: "boolean" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error(USAGE);
		return 2;
	}
	if (values.help) {
		console.error(USAGE);
		return 0;
	}
	if (values["vector-store"] && !values.embedder) {
		console.error("--vector-store keeps vectors: give --embedder too.");
		return 2;
	}
	try {
		const server = await createServer(await serverOptionsOf(values));
		await server.connect(new StdioServerTransport());
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
	return 0;
}
