import type { Project } from "./spec-file";
import type { ToolDefinition } from "./tools/shared";

/** The last call waiting on each project, by its real path: two servers of one process share it. */
const last = new Map<string, Promise<unknown>>();

/** Runs `work` once every call given before it for the same project has settled. */
function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
	const turn = (last.get(root) ?? Promise.resolve()).then(work);
	const settled = turn.then(
		() => {},
		() => {},
	);
	last.set(root, settled);
	settled.then(() => {
		if (last.get(root) === settled) last.delete(root);
	});
	return turn;
}

/**
 * A tool that writes, one call at a time for each project: what it reads,
 * validates, writes and generates is of one spec. Each call remembers the text
 * of the files it read, so that `writeSpec` refuses a file something else
 * changed since. A call does not wait for another tool, so no turn waits for
 * itself.
 */
export function takingTurns(tool: ToolDefinition): ToolDefinition {
	return {
		...tool,
		handle: (args, project: Project) =>
			inTurn(project.root, () =>
				tool.handle(args, { ...project, read: new Map() }),
			),
	};
}
