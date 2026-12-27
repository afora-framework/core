import { declarationSchemas, specSchema } from "@afora/codegen";
import { ToolError } from "../extract";
import { outlineOf } from "../outline";
import { textResult } from "../text-result";
import { type Json, json, type ToolDefinition } from "./shared";

type SchemaKind = keyof typeof declarationSchemas;

/** The kinds that have a schema, read from it. */
const SCHEMA_KINDS = Object.keys(declarationSchemas) as SchemaKind[];

/** The definitions of the spec (`$defs`) that `schema` uses, and those these use. */
function definitionsIn(schema: Json): Json {
	const all = json<{ $defs: Json }>(specSchema).$defs;
	const found: Record<string, unknown> = {};
	const visit = (part: unknown): void => {
		for (const [, name = ""] of JSON.stringify(part).matchAll(
			/"#\/\$defs\/(\w+)"/g,
		)) {
			if (Object.hasOwn(found, name)) continue;
			found[name] = all[name];
			visit(all[name]);
		}
	};
	visit(schema);
	return found;
}

/** The JSON Schema of a whole spec, or of one kind of declaration with the `$defs` it uses. */
function schemaOf(kind?: SchemaKind): Json {
	if (kind === undefined) return json<Json>(specSchema);
	const schema = json<Json>(declarationSchemas[kind]);
	const $defs = definitionsIn(schema);
	return Object.keys($defs).length > 0 ? { ...schema, $defs } : schema;
}

/**
 * The kind whose declarations a collection of the spec holds (`entities`:
 * `entity`). Two kinds may have one schema, so the name tells them apart.
 */
function kindIn(schema: Json, collection: string): SchemaKind | undefined {
	const text = JSON.stringify(schema);
	return SCHEMA_KINDS.find(
		(kind) =>
			collection.startsWith(kind.replace(/y$/, "")) &&
			JSON.stringify(declarationSchemas[kind]) === text,
	);
}

/** The outline of a kind, with those of the definitions it uses; without a kind, of the top-level keys. */
function outlineOfKind(kind?: SchemaKind) {
	const outline = outlineOf(
		schemaOf(kind),
		kind === undefined ? kindIn : undefined,
	);
	const definitions = Object.entries(
		kind === undefined ? {} : definitionsIn(schemaOf(kind)),
	)
		.map(([name, schema]) => `\n${name}: ${outlineOf(schema)}\n`)
		.join("");
	return textResult({
		kind: kind ?? "afora.json",
		note:
			kind === undefined
				? "A key with ? may be left out. The shape of a kind: afora_schema({ kind }). `full: true` gives the JSON Schema."
				: "A key with ? may be left out. How to use a part: afora_docs({ need }). What is cut here: `full: true`.",
		text: `${kind ?? "afora.json"}: ${outline}\n${definitions}`,
	});
}

export const aforaSchemaTool: ToolDefinition = {
	name: "afora_schema",
	description:
		"The shape of a kind of declaration (the `declaration` of afora_spec_upsert), a line per key, or of the top level of afora.json. Read it when unsure of a shape.",
	inputSchema: {
		type: "object",
		properties: {
			kind: {
				type: "string",
				enum: [...SCHEMA_KINDS],
				description: "Omit for the top level.",
			},
			full: {
				type: "boolean",
				description: "The JSON Schema instead, much longer.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle({ kind, full }) {
		if (kind !== undefined && !SCHEMA_KINDS.includes(kind as SchemaKind)) {
			throw new ToolError(
				`\`kind\` must be one of: ${SCHEMA_KINDS.join(", ")}.`,
			);
		}
		if (full !== undefined && typeof full !== "boolean") {
			throw new ToolError("`full` must be a boolean.");
		}
		const of = kind as SchemaKind | undefined;
		return full === true ? schemaOf(of) : outlineOfKind(of);
	},
};
