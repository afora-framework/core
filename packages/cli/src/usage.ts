/** The usage of `afora`. Each command is told in full in docs/cli.md. */
export const USAGE = `afora: the afora command line

Usage:
  afora check [afora.json] [--target a,b] [--out dir] [--lock afora.lock.json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    validate the spec, and the pin of its remotes
                                                    against their files (no network)
  afora generate [afora.json] [--out dir] [--check] [--lock afora.lock.json] [--max-bytes n] [--timeout ms] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    write the code (to output.dir, or --out) and
                                                    read and pin the contracts of the remotes; with
                                                    --check, write nothing and fail when it would
  afora dev [afora.json] [--out dir] [--run "<command>"] [--trace] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    watch the spec, what it extends and its
                                                    catalogs: check and generate on each change,
                                                    and restart --run when a file changed;
                                                    with --trace, print each request it handles
  afora extract <file.ts>#App [--output-dir dir] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    print the afora.json of an application
  afora schema lock <file.ts>#App [--out afora.lock.json] [--force]
                                                    write the schema lock of the application
  afora schema check <file.ts>#App [--lock afora.lock.json]
                                                    fail when the lock is stale or a change
                                                    is not declared
  afora validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    write validators for a client, which parse
                                                    as the blueprints do without @afora/core
  afora client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    write a typed client of the use cases of a
                                                    spec, or of the contracts a server serves
  afora diff <old> <new> [--fail-on weaker|any] [--format text|json]
                                                    compare the API of two specs or two describe() outputs
  afora add <formula> --to <Entity> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--options json] [--without a,b] [--access json] [--dry] [--yes] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    show what a formula gives an entity
                                                    (keys, use cases, who may call them, stored
                                                    rows), then write it once confirmed, or with
                                                    --yes; with --dry, only show it
  afora eject <formula> --from <Entity> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--only part] [--dry] [--yes] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    write what a formula gives an entity as
                                                    declarations of its own, and generate
  afora upgrade-formula <formula> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--dry] [--yes] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    show what the installed version of a formula
                                                    changes (access that widens first, keys,
                                                    routes, indexes) since the one accepted in
                                                    afora.lock.json, and accept it
  afora remove <formula> --from <Entity> [afora.json | <file.ts>#App] [--drop-keys] [--lock afora.lock.json] [--dry] [--yes] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    take a formula out of an entity: its use cases
                                                    and routes go, its keys and their data stay
                                                    unless --drop-keys
  afora explain <Entity> [afora.json | <file.ts>#App] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    list each part of an entity and where it
                                                    comes from
  afora diagram [afora.json | <file.ts>#App] [--view entities|operations|events] [--format mermaid|plantuml] [--out file] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
                                                    print a diagram of the application
  afora env [afora.json] [--format list|dotenv|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
                                                    list the environment variables the spec
                                                    declares, never their values
  afora init [--agent claude|agents|cursor|codex] [--app <file.ts>#App] [--dry-run] [--force] [--no-install]
                                                    set up an agent for the project: its MCP
                                                    entry, its instructions and a check script
                                                    (without --agent, each client whose files
                                                    are there), then install the packages of
                                                    afora it lacks, unless --no-install
  afora models check [afora.json]                    say which model ids of openRouterModel do not
                                                    exist, or lack tools or structured output the
                                                    spec uses (reads the public list of OpenRouter)
  afora rag index [afora.json | <file.ts>#App] [--embedder module] [--vector-store module] [--dry-run] [--watch] [--force]
                                                    keep the index of the chunks of the project,
                                                    embedding only what changed (needs
                                                    @afora/rag)
  afora new package <name> --kind provider|sink|service|property|formula [--dir path] [--license]
                                                    write a package for afora that builds, passes
                                                    the contract test of its kind and is found by
                                                    afora check (no network, nothing overwritten)
  afora mcp [--project dir] [--app <file.ts>#App] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--probe] [--embedder module] [--vector-store module]
                                                    run the MCP server of the project on stdio
                                                    (needs @afora/mcp)
  afora --version                                   the versions of the afora packages
  afora --help                                      this text; afora <command> --help for one

Global flags, before or after the command:
  --plain                                           the plain output of afora-codegen: no color,
                                                    no interface (also outside a terminal, in
                                                    CI, with NO_COLOR or TERM=dumb)
  --json                                            one JSON document on standard output
  --lang en|pt                                      the language of the interface (AFORA_LANG)
  --no-motion                                       no animation (AFORA_NO_MOTION)

The catalogs are read from the "afora" field of the package.json of each package the
project lists in dependencies or devDependencies; the catalog flags add to them.
afora-codegen and afora-mcp take the same commands and flags, except init --no-install:
only afora init installs packages.
Exit codes: 0 success, 1 failure, 2 a command used wrongly.`;

/** The usage lines of `command` (with their descriptions). */
export function usageOf(command: string): string {
	const lines = USAGE.split("\n");
	const picked: string[] = [];
	let taking = false;
	for (const line of lines) {
		if (line.startsWith("  afora ")) {
			taking = line.startsWith(`  afora ${command} `);
		} else if (!line.startsWith("      ")) taking = false;
		if (taking) picked.push(line);
	}
	return `Usage:\n${picked.join("\n")}`;
}
