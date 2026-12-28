/** The chunks `afora_search` reads of the project: of its application, else of its afora.json. */
import { resolve, sep } from "node:path";
import { chunksOfSpec } from "@afora/codegen/chunks";
import { type Chunk, chunksOf } from "@afora/rag/experimental";
import { describeApp } from "./extract";
import {
	codegenOptionsOf,
	type Project,
	readSpec,
	validateInProject,
} from "./spec-file";

export interface ProjectChunks {
	readonly chunks: readonly Chunk[];
	/** Where they were declared: afora.json, or the file of the application. */
	readonly source: string;
	/** Whether they are the whole project: an index is written for that only. */
	readonly whole: boolean;
	/** Why there are none, or not all. */
	readonly note?: string;
}

const none = (note: string): ProjectChunks => ({
	chunks: [],
	source: "",
	whole: false,
	note,
});

/**
 * The project as chunks. It never throws: a project that cannot be read gives
 * no chunk and a sentence that names no path outside the project.
 */
export async function projectChunks(project: Project): Promise<ProjectChunks> {
	const { app, root } = project;
	try {
		if (app) {
			const file = app.slice(0, app.lastIndexOf("#"));
			const chunks = chunksOf((await describeApp(root, app)) as object);
			const absolute = resolve(root, file);
			return {
				chunks,
				// describeApp has refused a file outside the project
				source: absolute.slice(root.length + 1).replaceAll(sep, "/"),
				whole: true,
			};
		}
		const spec = await readSpec(project);
		if (spec === undefined) {
			return none(
				"There is no afora.json and no --app: only the documentation is searched.",
			);
		}
		const { issues, extended } = await validateInProject(
			project,
			spec,
			undefined,
			{ lock: false },
		);
		const chunks = chunksOfSpec(
			spec,
			extended,
			await codegenOptionsOf(project),
		);
		return {
			chunks,
			source: "afora.json",
			whole: issues.length === 0,
			...(issues.length > 0
				? {
						note: "afora.json has issues: what it declares may be read in part (afora_spec_validate).",
					}
				: {}),
		};
	} catch (error) {
		if (project.signal?.aborted) throw error;
		return none(
			app
				? "The application could not be read: see afora_project."
				: "afora.json could not be read: see afora_spec_validate.",
		);
	}
}
