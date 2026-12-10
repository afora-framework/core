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
 * The package that could not be loaded, when `error` says that one is not
 * installed (or does not export what is imported, an older version):
 * `@afora/codegen` itself, or a package it imports, such as its peers
 * `@afora/core` and `typebox`. `undefined` for any other error.
 */
export function missingPackageOf(
	error: unknown,
	owner: string,
): { readonly name: string; readonly entry: boolean } | undefined {
	const code = (error as { code?: unknown } | null)?.code;
	const message = error instanceof Error ? error.message : String(error);
	if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
		return message.includes(owner) ? { name: owner, entry: true } : undefined;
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
	return { name: packageOf(specifier), entry: false };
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
		const version = ownManifest().version;
		const afora = missing.name.startsWith("@afora/");
		const spec = afora && version ? `${missing.name}@${version}` : missing.name;
		// The peers of the afora packages are dependencies of the project.
		const dev = missing.name === pkg || missing.name === "@afora/mcp";
		const what =
			missing.name === pkg
				? `${pkg}${missing.entry ? " with its ./cli entry (an older version is installed)" : ""}, which is not installed`
				: `${missing.name}, which ${pkg} imports and is not installed`;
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
