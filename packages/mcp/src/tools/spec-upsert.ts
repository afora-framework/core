import type { Spec } from "@afora/codegen";
import { ToolError } from "../extract";
import { targetSpec } from "../spec-file";
import {
	checkGenerate,
	GENERATE_INPUT,
	saveIfValid,
	withGeneration,
} from "./save";
import {
	COLLECTION_OF,
	currentSpec,
	type Json,
	KINDS,
	kindOf,
	nameOf,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecUpsertTool: ToolDefinition = {
	name: "afora_spec_upsert",
	description:
		"Adds or replaces ONE declaration in afora.json (creating the file if needed), validates the whole spec and writes only if it is valid; otherwise it returns the issues and writes nothing. Declare what a declaration references first. The shape of `declaration` for a `kind`: afora_schema.",
	inputSchema: {
		type: "object",
		properties: {
			kind: {
				type: "string",
				enum: [...KINDS],
				description: "Which collection the declaration belongs to.",
			},
			name: {
				type: "string",
				pattern: "^[A-Z][A-Za-z0-9]*$",
				description: "PascalCase name, unique across all kinds.",
			},
			declaration: {
				description:
					"The declaration, as JSON. Its JSON Schema: afora_schema with this `kind`; the shapes by kind: afora_docs packages/mcp.",
				type: "object",
			},
			spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			generate: GENERATE_INPUT,
		},
		required: ["kind", "name", "declaration"],
		additionalProperties: false,
	},
	readOnly: false,
	async handle(args, project) {
		checkGenerate(args.generate);
		const kind = kindOf(args.kind);
		const name = nameOf(args.name);
		const declaration = args.declaration;
		if (
			typeof declaration !== "object" ||
			declaration === null ||
			Array.isArray(declaration)
		) {
			throw new ToolError("`declaration` must be a JSON object.");
		}
		const file = await targetSpec(project, args.spec);
		const { spec, source } = await currentSpec(project, file);
		const collection = COLLECTION_OF[kind];
		const existing = (spec as unknown as Json)[collection] as Json | undefined;
		const next = {
			...spec,
			[collection]: { ...(existing ?? {}), [name]: declaration },
		} as unknown as Spec;
		const saved = await saveIfValid(project, file, next, {
			action: existing && Object.hasOwn(existing, name) ? "replaced" : "added",
			kind,
			name,
			...(source === "app"
				? {
						note: "There was no afora.json: started from the spec extracted from the application.",
					}
				: {}),
		});
		return withGeneration(project, file, saved, args.generate);
	},
};
