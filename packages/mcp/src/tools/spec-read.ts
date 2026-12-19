import { extractFromApp, ToolError } from "../extract";
import { readSpec, targetSpec, validateInProject } from "../spec-file";
import {
	issuesResult,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecReadTool: ToolDefinition = {
	name: "afora_spec_read",
	description:
		"Reads afora.json (or, with `spec`, a spec it extends) with its validation issues; with no afora.json and an --app, the spec extracted from that code, not written. Use it before editing.",
	inputSchema: {
		type: "object",
		properties: {
			spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle(args, project) {
		const file = await targetSpec(project, args.spec);
		const spec = await readSpec(project, file);
		if (spec) {
			const { issues } = await validateInProject(project, spec, file);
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
			note: 'There is no afora.json yet. Start with afora_spec_upsert (it creates one) or afora_spec_write with { "version": 1, ... }.',
		};
	},
};
