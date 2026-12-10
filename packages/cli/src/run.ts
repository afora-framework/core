import type { Owner } from "./commands";
import { type Io, processIo } from "./io";
import { outputMode } from "./mode";
import { parse } from "./parse";
import { USAGE, usageOf } from "./usage";
import { ownManifest, versionReport } from "./version";

/** The `main(argv)` a package exports from its `./cli` entry. */
export interface PackageCli {
	main(argv: string[], options?: { readonly bin?: string }): Promise<number>;
}

/** How `afora` loads the package that runs a command; a test replaces it. */
export type LoadCli = (owner: Owner) => Promise<PackageCli>;

const PACKAGES: Readonly<Record<Owner, string>> = {
	codegen: "@afora/codegen",
	mcp: "@afora/mcp",
};

/**
 * The `./cli` entry of `@afora/mcp`, an optional peer. A specifier held in a
 * variable, so that neither the type check nor the declaration build of this
 * package needs `@afora/mcp` (or its built types) to be there: its `main`
 * is typed by `PackageCli`, and a project without it gets the message of
 * `run`.
 */
const MCP_CLI: string = "@afora/mcp/cli";

/** Imports the `./cli` entry of the package that owns a command. */
export const loadCli: LoadCli = (owner) =>
	owner === "codegen"
		? import("@afora/codegen/cli")
		: (import(MCP_CLI) as Promise<PackageCli>);

/** The package name of a module specifier: `@scope/name` or `name`. */
const packageOf = (specifier: string): string =>
	specifier
		.split("/")
		.slice(0, specifier.startsWith("@") ? 2 : 1)
		.join("/");

/**
 * The package whose manifest `message` names after ` in `
 * (`... in <p>/node_modules/@afora/core/package.json imported from ...`):
 * the segments after the last `node_modules` of that path, one or two for a
 * scoped name. Plain string work, so a long message costs one pass.
 */
function manifestPackageOf(message: string): string | undefined {
	const start = message.indexOf(" in ");
	if (start === -1) return undefined;
	const end = message.indexOf("package.json", start);
	if (end === -1) return undefined;
	const parts = message
		.slice(start + 4, end)
		.split(/[\\/]/)
		.filter((part) => part !== "");
	const at = parts.lastIndexOf("node_modules");
	if (at === -1) return undefined;
	const first = parts[at + 1];
	if (first === undefined) return undefined;
	if (!first.startsWith("@"))
		return parts.length === at + 2 ? first : undefined;
	const second = parts[at + 2];
	return second !== undefined && parts.length === at + 3
		? `${first}/${second}`
		: undefined;
}

/** Why a package could not be loaded, as `missingPackageOf` tells it. */
type MissingReason =
	/** Not installed. */
	| "missing"
	/** Installed, without the subpath imported from it: too old. */
	| "old"
	/** Not found as imported, which Bun also says of a subpath an old version lacks. */
	| "missing-or-old";

/**
 * The package that could not be loaded, when `error` says that one is not
 * installed or does not export what is imported (an older version):
 * `@afora/codegen` itself, or a package it imports, such as its peers
 * `@afora/core` and `typebox`. `undefined` for any other error.
 *
 * A subpath that is not exported names its package in the path of its
 * manifest (`... in <p>/node_modules/@afora/core/package.json imported from
 * <p>/node_modules/@afora/codegen/...`): that package, not the importer, is
 * the one to update.
 */
export function missingPackageOf(
	error: unknown,
	owner: string,
): { readonly name: string; readonly reason: MissingReason } | undefined {
	const code = (error as { code?: unknown } | null)?.code;
	const message = error instanceof Error ? error.message : String(error);
	if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
		const name = manifestPackageOf(message);
		return name === undefined ? undefined : { name, reason: "old" };
	}
	const named = /cannot find (?:package|module) ['"]([^'"]+)['"]/i.exec(
		message,
	);
	if (
		!named &&
		code !== "ERR_MODULE_NOT_FOUND" &&
		code !== "MODULE_NOT_FOUND"
	) {
		return undefined;
	}
	const specifier = named?.[1];
	if (
		specifier === undefined ||
		specifier.startsWith(".") ||
		specifier.startsWith("/")
	) {
		return undefined;
	}
	const name = packageOf(specifier);
	// The owner itself is imported by its ./cli entry, which every version
	// that afora can run has; a package it imports may be there, but older.
	return { name, reason: name === owner ? "missing" : "missing-or-old" };
}

/**
 * The version to install of `name`: the version of `afora` for a package
 * of afora (they are released together), the range `@afora/cli` takes as a
 * peer for another one when it is safe on a command line, else none.
 */
function installSpecOf(name: string): string {
	const manifest = ownManifest() as {
		version?: string;
		peerDependencies?: Record<string, string>;
	};
	if (name.startsWith("@afora/") && manifest.version) {
		return `${name}@${manifest.version}`;
	}
	const range = manifest.peerDependencies?.[name];
	return range && /^[\w.^~-]+$/.test(range) ? `${name}@${range}` : name;
}

/**
 * Runs `afora` with `argv` (the arguments after the binary); gives the exit
 * code: `0` success, `1` failure, `2` a command used wrongly. `afora` parses
 * the arguments and hands each command to the package that owns it, as
 * `main(argv)` of its `./cli` entry: `@afora/codegen` for every command but
 * `mcp`, and `@afora/mcp` (an optional peer) for `mcp`. It never installs a
 * package, runs `npx` or `bunx`, or looks for a command on the `PATH`.
 */
export async function run(
	argv: readonly string[],
	io: Io = processIo(),
	load: LoadCli = loadCli,
): Promise<number> {
	const parsed = parse(argv);
	// Every command is shown plain today; the interface of a terminal decides here.
	outputMode(io, parsed.kind === "run" ? parsed.command.name : undefined);
	if (parsed.kind === "help") {
		io.out(`${parsed.command ? usageOf(parsed.command) : USAGE}\n`);
		return 0;
	}
	if (parsed.kind === "version") {
		const { lines, warning } = versionReport(io.cwd);
		io.out(`${lines.join("\n")}\n`);
		if (warning) io.err(`warning: ${warning}\n`);
		return 0;
	}
	if (parsed.kind === "misuse") {
		io.err(
			`${parsed.message}\n\n${parsed.command ? usageOf(parsed.command) : USAGE}\n`,
		);
		return 2;
	}
	const pkg = PACKAGES[parsed.command.owner];
	let cli: PackageCli;
	try {
		cli = await load(parsed.command.owner);
	} catch (error) {
		const missing = missingPackageOf(error, pkg);
		if (missing === undefined) throw error;
		const spec = installSpecOf(missing.name);
		// The peers of the afora packages are dependencies of the project.
		const dev = missing.name === pkg || missing.name === "@afora/mcp";
		const own = missing.name === pkg;
		const what =
			missing.reason === "missing"
				? own
					? `${pkg}, which is not installed`
					: `${missing.name}, which ${pkg} imports and is not installed`
				: missing.reason === "old"
					? own
						? `a newer ${pkg}: the one installed has no ./cli entry`
						: `a newer ${missing.name}: the one installed is too old for ${pkg}`
					: `${missing.name}, which ${pkg} imports and is missing or too old`;
		io.err(
			`afora ${parsed.command.name} needs ${what}. Install it in the project:\n  bun add${dev ? " -d" : ""} ${spec}\n  (or: npm install${dev ? " -D" : ""} ${spec})\n`,
		);
		return 1;
	}
	if (parsed.command.owner === "codegen") {
		return cli.main([...parsed.forward], { bin: "afora" });
	}
	return cli.main([...parsed.forward]);
}
