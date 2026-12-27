/**
 * The cheap path of a cold run (--context cold, #462): the entry tool of the
 * server, the first of its tool list, called before any `afora_docs` call.
 * A run that never calls the entry tool, or reads the docs first, did not
 * reach it. The loop calls it with the name of every tool_use block of the
 * run in order, those it rejected for a bad input included.
 */
export function reachedCheapPath(
	names: readonly string[],
	entryTool: string,
): boolean {
	for (const name of names) {
		if (name === entryTool) return true;
		if (name === "afora_docs") return false;
	}
	return false;
}
