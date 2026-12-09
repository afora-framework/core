#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	type EventPolicyCatalogEntry,
	loadCatalog,
	type ProviderCatalogEntry,
	type ServiceCatalogEntry,
	type StageCatalogEntry,
} from "@afora/codegen";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, type ServerOptions } from "./server";

const USAGE = `afora-mcp: an MCP server (stdio) to build a domain from an afora.json

Usage: afora-mcp [--project <dir>] [--app <file.ts#Export>] [--providers <module>] [--stages <module>] [--policies <module>] [--services <module>]

  --project  the project directory; all writes stay inside it (default: the current directory)
  --app      an application to extract the spec from when the project has no afora.json, e.g. src/app.ts#App
  --providers a module (path from the project) exporting \`providers\` (or a default export): an array of
              { name, module, export } for the providers the spec's "use" may name (inMemory is built in)
  --stages   the same for the stages an output's pipe may name: \`stages\` (or a default export), an array of
              { name, module, export, kind? } (select and openapi are built in)
  --policies the same for the event policies a command may name: \`policies\` (or a default export), an array of
              { name, module, export } (publishEvents is built in)
  --services the same for the service builders a spec's services.<name>.use may name: \`services\` (or a default
              export), an array of { name, module, export, description?, options? }, options being the JSON Schema
              of the builder's options (none is built in)`;

/** The flags of `afora-mcp`, parsed. */
interface Flags {
	readonly project?: string;
	readonly app?: string;
	readonly providers?: string;
	readonly stages?: string;
	readonly policies?: string;
	readonly services?: string;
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
	return {
		...(providers ? { providers } : {}),
		...(stages ? { stages } : {}),
		...(policies ? { policies } : {}),
		...(services ? { services } : {}),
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
	try {
		const server = await createServer(await serverOptionsOf(values));
		await server.connect(new StdioServerTransport());
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
	return 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
	const code = await main(process.argv.slice(2));
	if (code !== 0) process.exit(code);
}
