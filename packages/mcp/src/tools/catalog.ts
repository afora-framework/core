import { catalog, replacedLine } from "@afora/codegen";
import { ToolError } from "../extract";
import { catalogsOf } from "../spec-file";
import type { Json, ToolDefinition } from "./shared";

/** The name an entry of the catalog goes by: the string itself, else its `name`, `action` or `kind`. */
function entryName(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (typeof entry !== "object" || entry === null) return undefined;
	const { name, action, kind } = entry as Json;
	const named = name ?? action ?? kind;
	return typeof named === "string" ? named : undefined;
}

/**
 * What `afora_catalog` answers: the whole catalog with no arguments (as it
 * always did), the list of its sections, one section, or the entries of a name.
 * `notes` (`catalogIssues`, `replaced`) say what is wrong with the catalog or
 * what a flag replaced: they are not a section, and come with every answer.
 */
function catalogPart(
	full: Json,
	notes: Json,
	section: unknown,
	name: unknown,
): unknown {
	if (section === undefined && name === undefined) return { ...full, ...notes };
	if (section !== undefined && typeof section !== "string") {
		throw new ToolError("`section` must be a string.");
	}
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		throw new ToolError("`name` must be a non-empty string.");
	}
	const sections = Object.keys(full).filter((key) => Array.isArray(full[key]));
	if (section === "index") {
		if (name !== undefined) {
			throw new ToolError(
				'`name` does not go with section "index": call afora_catalog({ name }) alone, or with a section to search.',
			);
		}
		return {
			sections: sections.map((key) => ({
				section: key,
				entries: (full[key] as unknown[]).length,
				chars: JSON.stringify(full[key]).length,
			})),
			note: "Read one with afora_catalog({ section }), or the entries of a name with afora_catalog({ name }).",
			...notes,
		};
	}
	if (section !== undefined && !sections.includes(section)) {
		throw new ToolError(
			`There is no section "${section}". The sections: index, ${sections.join(", ")}.`,
		);
	}
	const searched = section === undefined ? sections : [section];
	if (name === undefined) {
		return { section, entries: full[section as string], ...notes };
	}
	const found = searched.flatMap((key) =>
		(full[key] as unknown[])
			.filter((entry) => entryName(entry) === name)
			.map((entry) => ({ section: key, entry })),
	);
	if (found.length === 0) {
		throw new ToolError(
			`No entry is named "${name}"${section === undefined ? "" : ` in ${section}`}. Names are case-sensitive; afora_catalog({ section }) lists a section.`,
		);
	}
	return section === undefined
		? { name, entries: found, ...notes }
		: { section, name, entries: found.map(({ entry }) => entry), ...notes };
}

export const aforaCatalogTool: ToolDefinition = {
	name: "afora_catalog",
	description:
		'What an afora.json can use (properties, record plugins, repository actions, ensure kinds, exceptions, providers, stages, policies, services, standard use cases), read from @afora/core and the project\'s packages. `section: "index"` lists the sections, `section` gives one and `name` the entries of a name; no arguments give everything. Call it before writing a declaration; do not guess names.',
	inputSchema: {
		type: "object",
		properties: {
			section: {
				type: "string",
				description:
					'"index" for the list of sections, or one of them: properties, recordPlugins, repositoryActions, ensureKinds, useCases, coreExceptions, providers, stages...',
			},
			name: {
				type: "string",
				description:
					"Only the entries of this name (a property, plugin, action, ensure kind, use case, exception...), in `section` or in every section.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	handle: async (args, project) => {
		// Read again on each call: a package installed since the last one is listed.
		const { options, issues, replaced } = await catalogsOf(project);
		const full: Json = {
			...catalog(),
			providers: [
				{
					name: "inMemory",
					builtin: true,
					note: 'provider: "inMemory" (or { "use": "inMemory" }), no options.',
				},
				...(options.providers ?? []),
			],
			stages: [
				...catalog().stages,
				...(options.stages ?? []).map((stage) => ({
					...stage,
					builtin: false,
				})),
			],
			policies: [
				...catalog().policies,
				...(options.policies ?? []).map((policy) => ({
					...policy,
					builtin: false,
				})),
			],
			services: [...(options.services ?? [])],
		};
		const notes: Json = {
			...(issues.length > 0 ? { catalogIssues: issues } : {}),
			...(replaced.length > 0 ? { replaced: replaced.map(replacedLine) } : {}),
		};
		return catalogPart(full, notes, args.section, args.name);
	},
};
