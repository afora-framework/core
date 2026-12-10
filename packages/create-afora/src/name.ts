import { builtinModules } from "node:module";

/** The characters a name may hold after its first: a-z, 0-9, `-`, `.`, `_`, `~`. */
const isNameChar = (char: string) =>
	(char >= "a" && char <= "z") ||
	(char >= "0" && char <= "9") ||
	char === "-" ||
	char === "." ||
	char === "_" ||
	char === "~";

/** Names npm refuses for a new package. */
const RESERVED = new Set(["node_modules", "favicon.ico"]);

/**
 * Why `name` cannot be the name of the project, or `undefined` when it can.
 * The name is both the directory, made in the current one, and the `name` of
 * its package.json, so it is what npm takes for a new unscoped package: 1 to
 * 214 characters, lowercase letters, digits, `-`, `.`, `_` and `~`, starting
 * with a letter or a digit, and not a module built into Node. A path
 * separator, a scope, `.` and `..` are refused with the rest.
 */
export function nameProblem(name: string): string | undefined {
	if (name.length === 0) return "it is empty";
	if (name.includes("/") || name.includes("\\"))
		return "it holds a path separator: give the name of a new directory in the current one";
	if (name.length > 214) return "it is longer than 214 characters";
	const first = name[0] as string;
	if (!((first >= "a" && first <= "z") || (first >= "0" && first <= "9")))
		return "it must start with a lowercase letter or a digit";
	for (const char of name) {
		if (!isNameChar(char))
			return "it may hold only lowercase letters, digits, -, ., _ and ~";
	}
	if (RESERVED.has(name)) return "npm reserves it";
	if (builtinModules.includes(name)) return "it is a module built into Node";
	return undefined;
}
