import {
	findNode,
	type ResolvedSpec,
	type Spec,
	type SpecIssue,
	sliceOf,
	specGraphOf,
	specOfNodes,
	writableSpec,
} from "@afora/codegen";
import { extractFromApp, ToolError } from "../extract";
import { readSpec, targetSpec, validateInProject } from "../spec-file";
import {
	issuesResult,
	notesResult,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

/** What is at `path` of `spec`; `undefined` when nothing is. */
const valueAt = (spec: Spec, path: readonly (string | number)[]): unknown =>
	path.reduce<unknown>(
		(held, key) => (held as Record<string, unknown> | undefined)?.[key],
		spec,
	);

/** `complete` as it can be written back, and whether a formula gives what is at a path of it. */
function withoutGiven(complete: Spec) {
	const writable = writableSpec(complete);
	return {
		writable,
		// What a formula gives is not written: the entry that names it gives it.
		isGiven: (path: readonly (string | number)[]): boolean =>
			writable !== complete &&
			JSON.stringify(valueAt(writable, path)) !==
				JSON.stringify(valueAt(complete, path)),
	};
}

/**
 * One node of the complete `spec`, those it refers to and the names of the
 * next ones, with the issues of what is given. What formulas give is left out
 * of what can be written back; asked for, it is in `value`.
 */
function aboutNode(
	spec: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
	issues: readonly SpecIssue[],
	about: string,
) {
	const graph = specGraphOf(spec, extended);
	const [issue] = issues;
	if (graph.size === 0 && issue) {
		throw new ToolError(`The spec cannot be read: ${issue.message}`);
	}
	const { ids, suggestions } = findNode(graph, about);
	const [id, ...others] = ids;
	if (id === undefined || others.length > 0) {
		const near = [...ids, ...suggestions].map((name) => `"${name}"`).join(", ");
		throw new ToolError(
			`${
				id === undefined
					? `The spec has nothing named ${JSON.stringify(about)}.`
					: `${JSON.stringify(about)} names several.`
			}${near === "" ? "" : ` Did you mean one of: ${near}?`}`,
		);
	}
	const { nodes, names } = sliceOf(graph, id);
	const told = issues.filter(({ path }) =>
		nodes.some((node) => node.path.every((key, at) => path[at] === key)),
	);
	const { writable } = withoutGiven(spec);
	const written = nodes.flatMap((node) => {
		if (node.inherited !== undefined) return [node];
		const value = valueAt(writable, node.path);
		return value === undefined ? [] : [{ ...node, value }];
	});
	const asked = graph.get(id);
	return {
		about: id,
		...specOfNodes(written),
		...(asked === undefined || written.some((node) => node.id === id)
			? {}
			: { value: asked.value }),
		...(names.length > 0 ? { names } : {}),
		...(told.length > 0 ? { issues: told } : {}),
	};
}

export const aforaSpecReadTool: ToolDefinition = {
	name: "afora_spec_read",
	description:
		"Start here: afora.json (or, with `spec`, a spec it extends) with its validation issues, or how to create it when there is none; with no file and an --app, the spec extracted from that code, not written.",
	inputSchema: {
		type: "object",
		properties: {
			spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			about: {
				type: "string",
				description: "Only this declaration and what it references.",
			},
			derived: {
				type: "boolean",
				description:
					"Fill in what the spec leaves out, and say where each value came from.",
			},
		},
		additionalProperties: false,
	},
	readOnly: true,
	async handle(args, project) {
		if (args.derived !== undefined && typeof args.derived !== "boolean") {
			throw new ToolError("`derived` must be a boolean.");
		}
		const { about } = args;
		if (about !== undefined && (typeof about !== "string" || about === "")) {
			throw new ToolError("`about` must be the name of a declaration.");
		}
		if (about !== undefined && args.derived !== undefined) {
			throw new ToolError("`about` goes without `derived`.");
		}
		const file = await targetSpec(project, args.spec);
		const spec = await readSpec(project, file);
		if (spec) {
			const { issues, notes, complete, derived, extended } =
				await validateInProject(project, spec, file);
			if (about !== undefined) {
				const slice = aboutNode(complete, extended, issues, about);
				const held = slice.spec as Record<string, object | undefined>;
				const { isGiven } = withoutGiven(complete);
				const told = derived.filter(
					({ path: [key = "", name = ""] }) =>
						name === slice.about || Object.hasOwn(held[key] ?? {}, name),
				);
				const filled = told
					.filter(({ path }) => !isGiven(path))
					.map(({ path }) => path.join("."));
				const given = told
					.filter(({ path }) => isGiven(path))
					.map(({ path }) => path.join("."));
				return {
					source: "file",
					path: file.path,
					...slice,
					// Not in the file: a pointer into one of these finds nothing.
					...(filled.length > 0 ? { derived: filled } : {}),
					// What the formulas give: never to write.
					...(given.length > 0 ? { given } : {}),
				};
			}
			if (args.derived === true) {
				const { writable, isGiven } = withoutGiven(complete);
				const paths = derived.map((value) => ({
					...value,
					given: isGiven(value.path),
				}));
				const given = paths.flatMap((value) =>
					value.given ? [value.path.join(".")] : [],
				);
				return {
					source: "file",
					path: file.path,
					// Each value is in `spec`, at its path.
					derived: Object.fromEntries(
						paths.flatMap((value) =>
							value.given
								? []
								: [
										[
											value.path.join("."),
											value.from.map((from) => from.join(".")),
										],
									],
						),
					),
					...(given.length > 0 ? { given } : {}),
					spec: writable,
					...issuesResult(issues),
					...notesResult(notes),
					note: `\`derived\` gives each path of \`spec\` that the file leaves out, with the paths it came from. Leave them out when you write, unless one must say otherwise.${given.length > 0 ? " `given` are the paths the formulas give, which `spec` leaves out: never write them." : ""}`,
				};
			}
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
			if (about !== undefined) {
				return { source: "app", ...aboutNode(extracted, {}, [], about) };
			}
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
			note: 'There is no afora.json yet. From a brief with HTTP routes, call afora_from_contract with them. Else read the names with afora_catalog, then create it with afora_spec_write { "spec": { "version": 1, ... }, "generate": true }.',
		};
	},
};
