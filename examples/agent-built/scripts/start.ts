/**
 * The application a run starts from, when its brief changes a finished one:
 * the files of a recorded run of the same side, copied into the project
 * before the model is called.
 */
import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type BriefVersion, briefEntry } from "../eval/briefs.ts";

const ROOT = resolve(import.meta.dir, "..");

/** What is copied from the recorded run of each side: its deliverable, and nothing of how it was made. */
export const START_FILES = {
	afora: ["afora.json", "src/domain"],
	baseline: ["app.ts"],
} as const;

/** Copies the starting application of `brief` into `dir`; does nothing for a brief that starts from none. */
export async function copyStart(
	brief: BriefVersion,
	side: keyof typeof START_FILES,
	dir: string,
): Promise<void> {
	const { start } = briefEntry(brief);
	if (!start) return;
	for (const file of START_FILES[side]) {
		await cp(join(ROOT, start[side], file), join(dir, file), {
			recursive: true,
		});
	}
}
