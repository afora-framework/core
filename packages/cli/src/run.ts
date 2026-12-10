import type { Owner } from "./commands";
import { type Io, processIo } from "./io";
import { outputMode } from "./mode";
import { parse } from "./parse";
import { USAGE, usageOf } from "./usage";
import { ownManifest, versionReport } from "./version";

/** The `main(argv)` a package exports from its `./cli` entry. */
export interface PackageCli {
	main(argv: string[]): Promise<number>;
}

/** How `afora` loads the package that runs a command; a test replaces it. */
export type LoadCli = (owner: Owner) => Promise<PackageCli>;

const PACKAGES: Readonly<Record<Owner, string>> = {
	codegen: "@afora/codegen",
	mcp: "@afora/mcp",
};

/** Imports the `./cli` entry of the package that owns a command. */
export const loadCli: LoadCli = (owner) =>
	owner === "codegen"
		? import("@afora/codegen/cli")
		: (import("@afora/mcp/cli") as Promise<PackageCli>);

/** Whether `error` says that `pkg` (or its `./cli` entry) cannot be found. */
function isMissing(error: unknown, pkg: string): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	const message = error instanceof Error ? error.message : String(error);
	return (
		(code === "ERR_MODULE_NOT_FOUND" ||
			code === "ERR_PACKAGE_PATH_NOT_EXPORTED" ||
			code === "MODULE_NOT_FOUND" ||
			/cannot find (package|module)/i.test(message)) &&
		message.includes(pkg)
	);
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
		if (!isMissing(error, pkg)) throw error;
		const version = ownManifest().version;
		const spec = version ? `${pkg}@${version}` : pkg;
		io.err(
			`afora ${parsed.command.name} needs ${pkg}${parsed.command.owner === "codegen" ? " with its ./cli entry" : ""}, which is not installed. Install it in the project:\n  bun add -d ${spec}\n  (or: npm install -D ${spec})\n`,
		);
		return 1;
	}
	return cli.main([...parsed.forward]);
}
