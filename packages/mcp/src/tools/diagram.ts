import {
	DIAGRAM_FORMATS,
	DIAGRAM_VIEWS,
	type DiagramFormat,
	type DiagramView,
	diagramOf,
} from "@afora/codegen";
import { Type } from "typebox";
import { applicationOf, extractFromApp, ToolError } from "../extract";
import { codegenOptionsOf, readSpec, validateInProject } from "../spec-file";
import { issuesResult, json, type ToolDefinition } from "./shared";

export const aforaDiagramTool: ToolDefinition = {
	name: "afora_diagram",
	description:
		"Draws the project as Mermaid (the default) or PlantUML text, read-only: `view` is entities (the default), operations or events. Reads afora.json, else the application. Use it to show what a change did.",
	inputSchema: json(
		Type.Object(
			{
				view: Type.Optional(
					Type.Union(
						DIAGRAM_VIEWS.map((view) => Type.Literal(view)),
						{ description: "What to draw. Default entities." },
					),
				),
				format: Type.Optional(
					Type.Union(
						DIAGRAM_FORMATS.map((format) => Type.Literal(format)),
						{ description: "The text format. Default mermaid." },
					),
				),
				app: Type.Optional(
					Type.String({
						description:
							'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
					}),
				),
				source: Type.Optional(
					Type.Union([Type.Literal("app"), Type.Literal("file")], {
						description:
							'Where to read the project from: "file" is afora.json, "app" the application. By default afora.json when it exists, else the application.',
					}),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args, project) {
		const view = (args.view ?? "entities") as DiagramView;
		const format = (args.format ?? "mermaid") as DiagramFormat;
		if (!DIAGRAM_VIEWS.includes(view)) {
			throw new ToolError(
				`\`view\` must be one of: ${DIAGRAM_VIEWS.join(", ")}.`,
			);
		}
		if (!DIAGRAM_FORMATS.includes(format)) {
			throw new ToolError(
				`\`format\` must be one of: ${DIAGRAM_FORMATS.join(", ")}.`,
			);
		}
		const { source } = args;
		if (source !== undefined && source !== "app" && source !== "file") {
			throw new ToolError('`source` must be "app" or "file".');
		}
		const app = applicationOf(project.root, args.app, project.app);
		if (source === "app" && !app) {
			throw new ToolError(
				'`source` is "app" and no application is known: pass `app` ("src/app.ts#App") or start the server with --app.',
			);
		}
		const spec = source === "app" ? undefined : await readSpec(project);
		if (spec) {
			const { issues, extended, complete } = await validateInProject(
				project,
				spec,
				undefined,
				{ lock: false },
			);
			if (issues.length > 0) {
				return {
					source: "file",
					...issuesResult(issues),
					hint: "afora.json has issues: fix them (afora_spec_validate) and draw again.",
				};
			}
			return {
				source: "file",
				view,
				format,
				diagram: diagramOf(complete, { view, format, extended }),
			};
		}
		if (source === "file") {
			throw new ToolError("There is no afora.json in the project.");
		}
		if (!app) {
			throw new ToolError(
				'There is no afora.json and no application was given. Pass `app` ("src/app.ts#App") or start the server with --app.',
			);
		}
		const extracted = await extractFromApp(project, app);
		return {
			source: "app",
			app,
			view,
			format,
			diagram: diagramOf(extracted, {
				view,
				format,
				formulas: (await codegenOptionsOf(project)).formulas ?? [],
			}),
		};
	},
};
