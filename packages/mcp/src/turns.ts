import type { Project } from "./spec-file";
import type { ToolDefinition } from "./tools/shared";

/** The last call waiting on each project, by its real path: two servers of one process share it. */
const last = new Map<string, Promise<void>>();

/**
 * Runs `work` once every call given before it for the same project has left
 * the line. It leaves when it settles, or before that by calling `leave`.
 */
function inTurn<T>(
	root: string,
	work: (leave: () => void) => Promise<T>,
): Promise<T> {
	let leave = () => {};
	const left = new Promise<void>((resolve) => {
		leave = resolve;
	});
	const turn = (last.get(root) ?? Promise.resolve()).then(() => work(leave));
	turn.then(leave, leave);
	last.set(root, left);
	left.then(() => {
		if (last.get(root) === left) last.delete(root);
	});
	return turn;
}

/** Throws when the client cancelled the call, or gave up on it: nothing it does not know of is written. */
export function checkCancelled({ signal }: Project): void {
	if (signal?.aborted) {
		throw new Error("The call was cancelled, so nothing more was written.");
	}
}

/**
 * A tool that writes, one call at a time for each project: what it reads,
 * validates, writes and generates is of one spec. Each call remembers the text
 * of the files it read, so that `writeSpec` refuses a file something else
 * changed since. A call does not wait for another tool, so no turn waits for
 * itself. One that `writes` says writes nothing does not wait.
 */
export function takingTurns(
	tool: ToolDefinition,
	writes: (args: Record<string, unknown>) => boolean = () => true,
): ToolDefinition {
	return {
		...tool,
		handle: (args, project: Project) =>
			writes(args)
				? inTurn(project.root, async (leaveTurn) => {
						checkCancelled(project);
						return tool.handle(args, {
							...project,
							read: new Map(),
							leaveTurn,
						});
					})
				: tool.handle(args, project),
	};
}
