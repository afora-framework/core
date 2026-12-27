import type { Spec } from "@afora/codegen";
import { Type } from "typebox";
import { ToolError } from "../extract";
import { targetSpec } from "../spec-file";
import { saveIfValid } from "./save";
import {
	COLLECTION_OF,
	currentSpec,
	type Json,
	json,
	KINDS,
	kindOf,
	nameOf,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

export const aforaSpecRemoveTool: ToolDefinition = {
	name: "afora_spec_remove",
	description:
		"Removes ONE declaration from afora.json (or, with `spec`, from a spec it extends) and writes only if the spec stays valid, so remove what depends on it first. Otherwise it returns the issues, those of the specs that extend it included.",
	inputSchema: json(
		Type.Object(
			{
				kind: Type.Union(KINDS.map((kind) => Type.Literal(kind))),
				name: Type.String(),
				spec: Type.Optional(
					Type.String({ description: SPEC_PATH_DESCRIPTION }),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: false,
	async handle(args, project) {
		const kind = kindOf(args.kind);
		const name = nameOf(args.name);
		const file = await targetSpec(project, args.spec);
		const { spec } = await currentSpec(project, file);
		const collection = COLLECTION_OF[kind];
		const existing = (spec as unknown as Json)[collection] as Json | undefined;
		if (!existing || !Object.hasOwn(existing, name)) {
			throw new ToolError(
				`There is no ${kind} named "${name}" in ${file.path}.`,
			);
		}
		const { [name]: _removed, ...rest } = existing;
		const next = { ...spec } as unknown as Json;
		if (Object.keys(rest).length > 0) next[collection] = rest;
		else delete next[collection];
		return saveIfValid(
			project,
			file,
			next as unknown as Spec,
			{ action: "removed", kind, name },
			{ before: spec },
		);
	},
};
