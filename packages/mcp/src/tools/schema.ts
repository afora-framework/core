import {
	declarationSchemas,
	fieldDefinition,
	specSchema,
} from "@afora/codegen";
import {
	type Json,
	json,
	KINDS,
	type Kind,
	kindOf,
	type ToolDefinition,
} from "./shared";

/** The JSON Schema of a whole spec, or of one kind of declaration with the `$defs` it uses. */
function schemaOf(kind?: Kind): Json {
	if (kind === undefined) return json<Json>(specSchema);
	const schema = json<Json>(declarationSchemas[kind]);
	return JSON.stringify(schema).includes('"#/$defs/Field"')
		? { ...schema, $defs: { Field: json(fieldDefinition) } }
		: schema;
}

export const aforaSchemaTool: ToolDefinition = {
	name: "afora_schema",
	description:
		"The JSON Schema of afora.json, or with `kind` the JSON Schema of one kind of declaration (what afora_spec_upsert takes as `declaration`), with the `$defs` it uses. Read it when unsure of a declaration's shape.",
	inputSchema: {
		type: "object",
		properties: {
			kind: {
				type: "string",
				enum: [...KINDS],
				description: "A kind of declaration. Omit for the whole afora.json.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle(args) {
		return args.kind === undefined ? schemaOf() : schemaOf(kindOf(args.kind));
	},
};
