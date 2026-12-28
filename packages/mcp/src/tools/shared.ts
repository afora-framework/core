import type { COLLECTION_KEYS, Spec, SpecIssue } from "@afora/codegen";
import type { TSchema } from "typebox";
import { extractFromApp, ToolError } from "../extract";
import { type Project, readSpec, type SpecFile } from "../spec-file";

export const json = <T>(schema: TSchema): T =>
	JSON.parse(JSON.stringify(schema)) as T;

export const KINDS = [
	"property",
	"blueprint",
	"record",
	"entity",
	"view",
	"environment",
	"repository",
	"exception",
	"useCase",
	"command",
	"output",
] as const;
export type Kind = (typeof KINDS)[number];

export const COLLECTION_OF: Readonly<
	Record<Kind, (typeof COLLECTION_KEYS)[number]>
> = {
	property: "properties",
	blueprint: "blueprints",
	record: "records",
	entity: "entities",
	view: "views",
	environment: "environments",
	repository: "repositories",
	exception: "exceptions",
	useCase: "useCases",
	command: "commands",
	output: "outputs",
};

export type Json = Record<string, unknown>;

/** A tool: the name and description an agent sees, the JSON Schema of its input and its handler. */
export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Json;
	/** Of what `handle` gives: the server then answers it as structured content too. */
	readonly outputSchema?: Json;
	readonly readOnly: boolean;
	handle(args: Json, project: Project): Promise<unknown>;
}

/**
 * The `spec` of the tools that take a whole afora.json. Its JSON Schema is
 * not inlined: it would go with every request an agent makes, and the server
 * validates what it receives anyway. `afora_schema` gives its shape on demand.
 */
export const SPEC_OBJECT_INPUT = {
	type: "object",
	description:
		"The contents of afora.json. Its shape: afora_schema. Its JSON Schema: the resource afora://spec/schema.",
} as const;

export function issuesResult(issues: SpecIssue[]) {
	return { valid: issues.length === 0, issues };
}

/** The `notes` on what was derived, when there are any. */
export const notesResult = (notes: readonly SpecIssue[]) =>
	notes.length > 0 ? { notes } : {};

/** The issues and, beside them, the warnings and the notes: advice that leaves `valid` as it is. */
export function checkedResult(
	issues: SpecIssue[],
	{
		warnings,
		notes,
	}: {
		readonly warnings: readonly SpecIssue[];
		readonly notes: readonly SpecIssue[];
	},
) {
	return { ...issuesResult(issues), warnings, ...notesResult(notes) };
}

/** The spec to work on: the file, else the one extracted from the configured application, else an empty one. */
export async function currentSpec(
	project: Project,
	file: SpecFile,
): Promise<{ spec: Spec; source: "file" | "app" | "new" }> {
	const spec = await readSpec(project, file);
	if (spec) return { spec, source: "file" };
	if (!file.isRoot) throw new ToolError(`${file.path} cannot be read.`);
	if (project.app) {
		return {
			spec: await extractFromApp(project, project.app),
			source: "app",
		};
	}
	return { spec: { version: 1 }, source: "new" };
}

export function asSpec(value: unknown): Spec {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new ToolError(
			"`spec` must be a JSON object (the contents of afora.json).",
		);
	}
	return value as Spec;
}

export function kindOf(value: unknown): Kind {
	if (!KINDS.includes(value as Kind)) {
		throw new ToolError(`\`kind\` must be one of: ${KINDS.join(", ")}.`);
	}
	return value as Kind;
}

export function nameOf(value: unknown): string {
	if (typeof value !== "string" || value === "") {
		throw new ToolError(
			"`name` must be the PascalCase name of the declaration.",
		);
	}
	return value;
}

/** The `spec` argument of the tools that work on one spec file. */
export const SPEC_PATH_DESCRIPTION =
	"A spec that afora.json extends, at any depth, by its path from the project directory (packages/lib/afora.json); afora.json by default.";
