import { extractFromApp, ToolError } from "../extract";
import { readSpec, targetSpec, validateInProject } from "../spec-file";
import {
	issuesResult,
	notesResult,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecReadTool: ToolDefinition = {
	name: "afora_spec_read",
	description:
		"Start here: afora.json (or, with `spec`, a spec it extends) with its validation issues, or how to create it when there is none; with no file and an --app, the spec extracted from that code, not written.",
	inputSchema: {
		type: "object",
		properties: {
			spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			derived: {
				type: "boolean",
				description:
					"Fill in what the spec leaves out, and say where each value came from.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle(args, project) {
		if (args.derived !== undefined && typeof args.derived !== "boolean") {
			throw new ToolError("`derived` must be a boolean.");
		}
		const file = await targetSpec(project, args.spec);
		const spec = await readSpec(project, file);
		if (spec) {
			const { issues, notes, complete, derived } = await validateInProject(
				project,
				spec,
				file,
			);
			if (args.derived === true) {
				return {
					source: "file",
					path: file.path,
					// Each value is in `spec`, at its path.
					derived: Object.fromEntries(
						derived.map((value) => [
							value.path.join("."),
							value.from.map((from) => from.join(".")),
						]),
					),
					spec: complete,
					...issuesResult(issues),
					...notesResult(notes),
					note: "`derived` gives each path of `spec` that the file leaves out, with the paths it came from. Leave them out when you write, unless one must say otherwise.",
				};
			}
			return {
				source: "file",
				path: file.path,
				spec,
				...issuesResult(issues),
			};
		}
		if (!file.isRoot) throw new ToolError(`${file.path} cannot be read.`);
		if (project.app) {
			const extracted = await extractFromApp(project.root, project.app);
			return {
				source: "app",
				app: project.app,
				spec: extracted,
				note: "Extracted from the code; nothing was written. afora_spec_write or afora_spec_upsert saves a spec as afora.json.",
			};
		}
		return {
			source: "none",
			spec: null,
			note: 'There is no afora.json yet. From a brief with HTTP routes, call afora_from_contract with them. Else read the names with afora_catalog, then create it with afora_spec_write { "spec": { "version": 1, ... }, "generate": true }.',
		};
	},
};
