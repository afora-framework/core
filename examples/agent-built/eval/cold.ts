/**
 * The cheap path of a cold run (--context cold, #462): the entry tool of the
 * server, the first of its tool list, called before any `afora_docs` call.
 * A run that never calls the entry tool, or reads the docs first, did not
 * reach it.
 */
export function reachedCheapPath(
	calls: readonly { readonly tool?: string; readonly resource?: string }[],
	entryTool: string,
): boolean {
	for (const call of calls) {
		if (call.tool === entryTool) return true;
		if (call.tool === "afora_docs") return false;
	}
	return false;
}
