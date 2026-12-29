# @afora/cli

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

The command line of afora: one binary, `afora`, for every command. It checks and generates an [`afora.json`](../../docs/afora-json.md), extracts the spec of an application, keeps its schema lock, writes validators, clients and diagrams, sets up an agent, writes a package for afora, watches the spec while you work, and runs the MCP server. Each command is run by the package that owns it, [`@afora/codegen`](../codegen/README.md) or [`@afora/mcp`](../mcp/README.md); this package parses the arguments, prints the usage and returns the exit code, and runs `new package`, `dev` and `rag index` itself.

```bash
bun add @afora/core typebox
bun add -d @afora/cli
# or: npm install @afora/core typebox && npm install -D @afora/cli
```

To build with an agent, one command installs these and `@afora/mcp`, and sets the agent up: `bunx @afora/cli init` (or `npx @afora/cli init`). See [`afora init`](../../docs/cli.md#afora-init).

`@afora/core` and TypeBox (`typebox: ^1`) are peer dependencies. `@afora/codegen` comes with it, at the same version. `@afora/mcp` is an optional peer: install it (`bun add -d @afora/mcp`) to run `afora mcp`. `afora` runs on Node >= 22 or Bun >= 1.4.4.

## Commands

```bash
afora check                          # validate afora.json
afora generate                       # write the code into output.dir
afora generate --check               # fail when the generated files differ from the spec
afora dev --run "bun src/server.ts"  # check and generate on each change, and restart the server
afora extract src/app.ts#App         # print the afora.json of an application
afora schema lock src/app.ts#App     # write afora.lock.json
afora schema check src/app.ts#App    # in CI: fail on a stale lock
afora validators --out web/src/validators
afora client --from https://api.example.com/.afora/contracts
afora diagram --view operations
afora rag index --embedder ./embedder.ts   # index the project for retrieval (needs @afora/rag)
afora init                           # set up Claude Code, Cursor, Codex... and install
afora models check                   # do the ids of openRouterModel exist?
afora new package afora-provider-audit --kind provider   # a package that passes its contract test
afora mcp --project .                # the MCP server, on stdio
afora --version
afora --help
```

Every command, flag, output and exit code is in [Command line](../../docs/cli.md). The exit codes are `0` for success, `1` for a failure and `2` for a command used wrongly: an unknown command or flag exits `2` with the usage on standard error.

## In a terminal

In a terminal, `afora` draws its interface in afora's colors: the symbol rising beside the word on `afora` and `--help`, a live tree of the spec on `check` with the name an unknown one likely meant, the files of `generate` under a progress bar with a summary, and a list to choose the agent of `init`. It speaks English or Portuguese (`--lang`, `AFORA_LANG`, the language of the system). Outside a terminal, in CI, with `NO_COLOR`, `FORCE_COLOR=0`, `TERM=dumb` or `--plain`, the output is that of `afora-codegen`, byte for byte, in English; `--json` gives one JSON document, and `--no-motion` (or `AFORA_NO_MOTION`) turns the animation off. React and Ink are loaded only when the interface moves or asks. See [In a terminal](../../docs/cli.md#in-a-terminal).

`@afora/cli/ui` exports the same interface (mode detection, the painter, the banner, a select, steps and the box of next steps) for the other command lines of afora.

## Catalogs

`check`, `generate`, `validators`, `client`, `diagram` and `mcp` find the providers, stages, event policies, services and formulas a spec may name in the packages of the project: the `"afora"` field of the `package.json` of each package the project lists in `dependencies` or `devDependencies`. With `@afora/drizzle` and `@afora/hono` installed, `{ "use": "drizzle" }` and `{ "sink": "hono" }` validate with no flag. `--providers`, `--stages`, `--policies`, `--services` and `--formulas` add to what was found, and `--no-discover` turns it off. See [Catalogs](../../docs/cli.md#catalogs).

## What it does not do

`afora` installs packages for `init` alone (`--no-install` skips it), never runs `npx` or `bunx` on its own, and never looks for a command of its own on the `PATH`. A command that needs a package that is not installed exits `1` and prints the command that installs it. `extract`, `schema` and `mcp --app` import the code of the project, as `afora-codegen` does; nothing else does.

`afora-codegen` and `afora-mcp`, the binaries of `@afora/codegen` and `@afora/mcp`, stay, with the same arguments and output; `afora-codegen init` writes the files and installs nothing.

## API

`run(argv, io?)` runs the command line and gives the exit code; `parse(argv)` gives what the arguments ask for, with the global flags, without running it. Everything `afora` prints itself goes through an `Io` (`out`, `err`, `env`, `isTTY`, `cwd`, and `terminal` for the interactive screens), and `displayOf(io, command, flags)` decides how a run is shown: `plain`, `color`, `rich` or `json`, with its color level and whether it moves.
