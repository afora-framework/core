import { Type } from "typebox";
import { applicationOf, extractFromApp, ToolError } from "../extract";
import { validateInProject } from "../spec-file";
import { issuesResult, json, type ToolDefinition } from "./shared";

export const aforaExtractTool: ToolDefinition = {
	name: "afora_extract",
	description:
		"Extracts the spec of an @afora/core Application of the project by importing it in a Bun subprocess (this runs its code); writes nothing. Review it, then save it with afora_spec_write.",
	inputSchema: json(
		Type.Object(
			{
				app: Type.Optional(
					Type.String({
						description:
							'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
					}),
				),
				outputDir: Type.Optional(
					Type.String({
						description: "output.dir for the spec; src/domain by default.",
					}),
				),
				imports: Type.Optional(
					Type.Record(Type.String(), Type.String(), {
						description:
							'Where what cannot be described is imported from, by key: a property name -> a module, or a key such as "useCases.<Name>" -> "./file.ts#export" (relative to output.dir). The keys: afora_docs packages/mcp.',
					}),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args, project) {
		const app = applicationOf(project.root, args.app, project.app);
		if (!app) {
			throw new ToolError(
				'Pass `app` ("src/app.ts#App") or start the server with --app.',
			);
		}
		const outputDir =
			typeof args.outputDir === "string" ? args.outputDir : undefined;
		const imports =
			typeof args.imports === "object" &&
			args.imports !== null &&
			!Array.isArray(args.imports)
				? (args.imports as Record<string, string>)
				: undefined;
		const spec = await extractFromApp(project, app, outputDir, imports);
		const { issues } = await validateInProject(project, spec, undefined, {
			lock: false,
		});
		return { source: "app", app, spec, ...issuesResult(issues) };
	},
};
