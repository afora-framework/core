import { wholeWriteHint } from "../hints";
import { readSpec, targetSpec } from "../spec-file";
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
		"Replaces the whole afora.json with `spec`; an invalid spec is not written. Use it to create the spec at once, set its top-level keys (provider, providers, services, log, publishers, delivery, queues, jobs, schedules, teams) or save one from afora_extract; with `path`, it replaces a spec the root extends.",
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
		const spec = asSpec(args.spec);
		// A file that cannot be read is replaced, with nothing to compare.
		const before = await readSpec(project, file).catch(() => undefined);
		const saved = await saveIfValid(
			project,
			file,
			spec,
			{ action: "replaced" },
			{ before },
		);
		const hint = saved.written
			? wholeWriteHint(before, spec, file.isRoot ? undefined : file.path)
			: undefined;
		return withGeneration(
			project,
			file,
			hint === undefined ? saved : { ...saved, hint },
			args.generate,
		);
	},
};
