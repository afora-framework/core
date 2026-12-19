import { ToolError } from "../extract";
import {
	dependentIssues,
	readSpec,
	targetSpec,
	validateInProject,
} from "../spec-file";
import {
	checkedResult,
	SPEC_OBJECT_INPUT,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecValidateTool: ToolDefinition = {
	name: "afora_spec_validate",
	description:
		"Validates a spec without writing: `spec` as an object (a draft), as a string (the path of a spec file), or omitted (afora.json on disk). Returns { valid, issues, warnings }, each { path, code, message, suggestion? }; warnings never make it invalid. Every code: afora_docs reference/spec-issue-codes.",
	inputSchema: {
		type: "object",
		properties: {
			spec: {
				anyOf: [
					{ ...SPEC_OBJECT_INPUT },
					{ type: "string", description: SPEC_PATH_DESCRIPTION },
				],
				description:
					"A draft spec (an object), or the path of a spec file of the project (a string). Omit to validate afora.json on disk.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle(args, project) {
		if (typeof args.spec === "object" && args.spec !== null) {
			const { issues, warnings } = await validateInProject(project, args.spec);
			return checkedResult(issues, warnings);
		}
		const file = await targetSpec(project, args.spec);
		const spec = await readSpec(project, file);
		if (spec === undefined) {
			throw new ToolError(
				`There is no ${file.path} to validate; pass \`spec\`.`,
			);
		}
		const { issues, warnings } = await validateInProject(project, spec, file);
		return checkedResult(
			[...issues, ...(await dependentIssues(project, file))],
			warnings,
		);
	},
};
