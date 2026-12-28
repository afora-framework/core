import type { IndexFiles } from "@afora/rag/experimental";

/** The files of an index in memory. */
export function memoryFiles(
	initial: Record<string, string> = {},
	alive: (pid: number) => boolean = () => false,
): IndexFiles & { readonly all: Map<string, string> } {
	const all = new Map(Object.entries(initial));
	return {
		all,
		alive,
		read: async (path) => all.get(path),
		write: async (path, text) => void all.set(path, text),
		rename: async (from, to) => {
			if (!all.has(from)) throw new Error("no such file");
			all.set(to, all.get(from) as string);
			all.delete(from);
		},
		create: async (path, text) => {
			if (all.has(path)) return false;
			all.set(path, text);
			return true;
		},
		remove: async (path) => void all.delete(path),
	};
}
