/** The characters a name may hold after its first: a-z, 0-9, `-`, `.` and `_`. */
const isNameChar = (char: string) =>
	(char >= "a" && char <= "z") ||
	(char >= "0" && char <= "9") ||
	char === "-" ||
	char === "." ||
	char === "_";

/** Names npm refuses for a new package. */
const RESERVED = new Set(["node_modules", "favicon.ico"]);

/**
 * The modules built into Node 22 (`builtinModules` without subpaths and
 * `node:` only ones), which npm refuses as the name of a new package. A
 * fixed list, not the `builtinModules` of the running runtime, so the
 * answer is the same on Bun (which adds `bun`, `ws`, `undici`...) and Node.
 * Names starting with `_` are refused by the first character anyway.
 */
const NODE_BUILTINS = new Set([
	"assert",
	"async_hooks",
	"buffer",
	"child_process",
	"cluster",
	"console",
	"constants",
	"crypto",
	"dgram",
	"diagnostics_channel",
	"dns",
	"domain",
	"events",
	"fs",
	"http",
	"http2",
	"https",
	"inspector",
	"module",
	"net",
	"os",
	"path",
	"perf_hooks",
	"process",
	"punycode",
	"querystring",
	"readline",
	"repl",
	"stream",
	"string_decoder",
	"sys",
	"timers",
	"tls",
	"trace_events",
	"tty",
	"url",
	"util",
	"v8",
	"vm",
	"wasi",
	"worker_threads",
	"zlib",
]);

/**
 * Why `name` cannot be the name of the project, or `undefined` when it can.
 * The name is both the directory, made in the current one, and the `name` of
 * its package.json, so it is what npm takes for a new unscoped package: 1 to
 * 214 characters, lowercase letters, digits, `-`, `.` and `_`, starting with
 * a letter or a digit, and not a module built into Node. A path separator, a
 * scope, `.` and `..` are refused with the rest. The answer is the same on
 * every runtime.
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
			return "it may hold only lowercase letters, digits, -, . and _";
	}
	if (RESERVED.has(name)) return "npm reserves it";
	if (NODE_BUILTINS.has(name)) return "it is a module built into Node";
	return undefined;
}
