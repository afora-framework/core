import { targetSpec } from "../spec-file";
import {
	checkGenerate,
	GENERATE_INPUT,
	saveIfValid,
	withGeneration,
} from "./save";
import {
	asSpec,
	SPEC_OBJECT_INPUT,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecWriteTool: ToolDefinition = {
	name: "afora_spec_write",
	description:
		"Replaces the whole afora.json with `spec`, validated first: an invalid spec is not written. Use it to create the spec in one go, to set its top-level keys (provider, providers, services, log, publishers) or to save one from afora_extract; with `path`, it replaces a spec the root extends.",
	inputSchema: {
		type: "object",
		properties: {
			spec: { ...SPEC_OBJECT_INPUT },
			path: { type: "string", description: SPEC_PATH_DESCRIPTION },
			generate: GENERATE_INPUT,
		},
		required: ["spec"],
		additionalProperties: false,
	},
	readOnly: false,
	async handle(args, project) {
		checkGenerate(args.generate);
		const file = await targetSpec(project, args.path, "path");
		const saved = await saveIfValid(project, file, asSpec(args.spec), {
			action: "replaced",
		});
		return withGeneration(project, file, saved, args.generate);
	},
};
