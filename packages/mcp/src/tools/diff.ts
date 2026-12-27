import { resolve } from "node:path";
import {
	type ApiDiffSide,
	apiDiffFails,
	diffApi,
	extendedIssues,
} from "@afora/codegen";
import { Type } from "typebox";
import { applicationOf, extractFromApp, ToolError } from "../extract";
import {
	codegenOptionsOf,
	type Project,
	readSpec,
	validateInProject,
} from "../spec-file";
import { issuesResult, json, type ToolDefinition } from "./shared";

/** A file of the project as a side of the comparison, or the problems of the spec it holds. */
async function sideOf(project: Project, path?: string) {
	const file = path
		? { absolute: resolve(project.root, path), path, isRoot: false }
		: undefined;
	const value: unknown = await readSpec(project, file);
	if (value === undefined) return undefined;
	// What has no `version` is a describe() output, compared as it is.
	if (!(typeof value === "object" && value !== null && "version" in value)) {
		return { side: { value } satisfies ApiDiffSide };
	}
	const { issues, extended, complete } = await validateInProject(
		project,
		value,
		file,
		{ lock: false },
	);
	if (issues.length > 0) return { issues };
	// One it extends is told by the references that lead to it.
	const [found] = extendedIssues(extended, await codegenOptionsOf(project));
	return found
		? { issues: [...found.issues], extended: found.references.join(" -> ") }
		: { side: { value: complete, extended } satisfies ApiDiffSide };
}

export const aforaDiffTool: ToolDefinition = {
	name: "afora_diff",
	description:
		"What changed in the API since `before`, read-only, and whether each change lets more callers through. Run it before finishing a change.",
	inputSchema: json(
		Type.Object(
			{
				before: Type.String({
					description: "Older afora.json or describe() JSON.",
				}),
				after: Type.Optional(
					Type.String({
						description: "Default afora.json, else the app.",
					}),
				),
				app: Type.Optional(Type.String()),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args, project) {
		if (typeof args.before !== "string" || args.before === "") {
			throw new ToolError("`before` must be the path of a file.");
		}
		const old = await sideOf(project, args.before);
		if (!old) throw new ToolError(`There is no file ${args.before}.`);
		if (old.issues) {
			return {
				file: args.before,
				...(old.extended === undefined ? {} : { extends: old.extended }),
				...issuesResult(old.issues),
			};
		}
		const after = typeof args.after === "string" ? args.after : undefined;
		let next = await sideOf(project, after);
		if (!next) {
			const app = applicationOf(project.root, args.app, project.app);
			if (after !== undefined || !app) {
				throw new ToolError(
					after === undefined
						? 'There is no afora.json and no application was given. Pass `after`, or `app` ("src/app.ts#App").'
						: `There is no file ${after}.`,
				);
			}
			next = { side: { value: await extractFromApp(project, app) } };
		}
		if (next.issues) {
			return {
				file: after ?? "afora.json",
				...(next.extended === undefined ? {} : { extends: next.extended }),
				...issuesResult(next.issues),
			};
		}
		let diff: ReturnType<typeof diffApi>;
		try {
			diff = diffApi(old.side, next.side, await codegenOptionsOf(project));
		} catch (error) {
			if (error instanceof TypeError) throw new ToolError(error.message);
			throw error;
		}
		return { weaker: apiDiffFails(diff, "weaker"), ...diff };
	},
};
