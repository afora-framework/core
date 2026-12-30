# Command line

`afora`, from `@afora/cli`, is the command line of afora: one binary for every command. It parses the arguments and hands each command to the package that owns it, `@afora/codegen` for the spec and the code, `@afora/mcp` for the MCP server; `new package`, `models check`, `dev` and `rag index` it runs itself. It is published as ESM with a `node` shebang and runs on Node >= 22 or Bun >= 1.4.4. `@afora/core` and TypeBox are peer dependencies, so install them in the project:

```bash
bun add @afora/core typebox
bun add -d @afora/cli               # afora; brings @afora/codegen
bun add -d @afora/mcp               # only for afora mcp
bunx afora --help                   # or: npx afora --help
```

`@afora/codegen` is a dependency of `@afora/cli`, at the same version. `@afora/mcp` is an optional peer, so a project that only checks and generates does not install the MCP SDK; without it, `afora mcp` exits `1` and prints the command that installs it. `afora` installs packages for [`init`](#afora-init) alone, never runs `npx` or `bunx` on its own, and never looks for a command of its own on the `PATH`: a command is part of the package or it does not exist. `bunx @afora/cli <command>` (or `npx`) runs it where it is not installed.

The two binaries the packages had before, `afora-codegen` and `afora-mcp`, stay: they take the same arguments and give the same output (see [Aliases](#aliases-afora-codegen-and-afora-mcp)). On npm, no package is named `afora`, so the bin name is free; a project that installs another package with an `afora` binary can call `afora-codegen` and `afora-mcp` instead, after adding `@afora/codegen` (and `@afora/mcp`) as direct dependencies: with an isolated linker (Bun, pnpm), the binaries of a dependency of `@afora/cli` are not on the path of the project.

This page is the reference of what each command takes, prints and returns. For the format of the spec, see [afora.json](afora-json.md), and for each issue code, the [troubleshooting](troubleshooting.md#afora-codegen-and-afora-mcp) table.

**Exit codes.** `0` for success, `1` for a failure (an invalid spec, a refused file, a lock that is stale, a file that cannot be loaded, a package that is not installed), `2` for a command used wrongly: an unknown command, an unknown flag, a flag without its value, a wrong number of arguments (`extract` without its `<file.ts>#App`, `check` with two files), `schema` without `lock` or `check` or with a flag of the other one, and, as the package that runs the command decides, `extract` without `#Export`, `diagram` with an unknown `--view` or `--format`, `client` without `--from`, with a `--max-bytes` or `--timeout` that is not a whole number or a URL that is not `http(s)`, `init` with an unknown `--agent`, without one when the project has the files of no client and there is no terminal to ask in, or with an `--app` that is not `<path>#Export` (letters, digits and `_ . / @ -` in the path), `dev` with an empty `--run`, or with `--trace` and no `--run`, and `new` without `package`, or with a `--kind` that is not one of its four (or without one when there is no terminal to ask in). A misuse prints the message and the usage of the command to standard error. With no command, or `--help`, `-h` or `help`, `afora` prints the usage to standard output and exits `0`; `afora <command> --help` prints the usage of that command.

## In a terminal

In a terminal, `afora` has an interface in afora's colors:

- `afora` and `afora --help`: the symbol rising from the horizon beside the word `afora`, the line and the version, then the commands in two columns.
- `check`: a live tree of the spec, each problem with its path, its code and, for an unknown name, the name it likely meant.
- `generate`: one file per line (`wrote`, `unchanged`, `removed`, `refused`, or `stale` for `--check`) under a progress bar, then a box with the counts and the time.
- `init` without `--agent`: a list of the agents to choose from with the arrows, when the files of the project tell none or several; typing filters it.
- `extract`, `schema`, `validators`, `diagram` and `client`: their usual output, with the status word of each line (`wrote`, `refused`...) in color.
- A command used wrongly: `✗ afora: unknown command "chek"` and `➜ did you mean "check"` on standard error, exit `2`.

Outside a terminal the output is the plain output of `afora-codegen`, byte for byte, in English, so scripts and CI read what they always read. The interface never changes what a command does, what it writes or its exit code.

| Mode    | When                                                                                                                                            | Output                                                            |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `plain` | standard output is not a terminal, or `CI`, `NO_COLOR` (any value), `FORCE_COLOR=0` or `TERM=dumb` is set, or `--plain`; always for `afora mcp` | the output of `afora-codegen`, in English                         |
| `json`  | `--json`                                                                                                                                        | one JSON document on standard output                              |
| `color` | standard output is a terminal and standard input is not                                                                                         | the screens, in color, drawn once, without prompts                |
| `rich`  | standard input and standard output are terminals, outside CI                                                                                    | the screens, moving, with prompts (Ink, loaded only in this mode) |

The colors follow the terminal: true color with `COLORTERM=truecolor` or `24bit` and in the terminals known to show it (iTerm2, VS Code, WezTerm, Ghostty, Hyper, Tabby), 256 colors with a `TERM` that says `256`, the 16 basic ones otherwise (with no red: problems are orange or yellow), and `FORCE_COLOR=1`, `2` or `3` to choose. `FORCE_COLOR` sets the level only: piped output stays plain. The palette is that of [the brand](brand.md#colors), for a dark terminal unless `AFORA_THEME=light` is set or `COLORFGBG` names a light background. `afora mcp` never writes the interface: its standard output is the protocol.

**Global flags**, before or after the command:

| Flag            | What it does                                                                     |
| --------------- | -------------------------------------------------------------------------------- |
| `--plain`       | the plain output, in a terminal too                                              |
| `--json`        | one JSON document on standard output, for scripts and agents                     |
| `--lang en\|pt` | the language of the interface                                                    |
| `--no-motion`   | the last frame of each screen at once: no sunrise, no spinner, no progress drawn |

**Environment variables:**

| Variable          | What it does                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| `AFORA_LANG`      | `en` or `pt`, as `--lang`                                                                         |
| `AFORA_NO_MOTION` | any value but `0` or `false`: as `--no-motion`                                                    |
| `AFORA_THEME`     | `dark` or `light`: the palette                                                                    |
| `NO_COLOR`        | set and not empty: plain                                                                          |
| `CI`              | set and not `0` or `false`: plain                                                                 |
| `TERM`            | `dumb`: plain; a `TERM` with `256`: 256 colors                                                    |
| `FORCE_COLOR`     | `0`: plain; `1`, `2`, `3`: the color level                                                        |
| `COLORTERM`       | `truecolor` or `24bit`: true color                                                                |
| `COLUMNS`         | the width, when the terminal does not say it (the banner puts the word under the symbol below 60) |
| `LINES`           | the height, when the terminal does not say it: a moving screen taller than it is drawn once       |

**What reaches the terminal.** Standard error is colored only when it is a terminal itself, so `afora check 2> err.log` writes no colors to the file; after a moving screen the one code that shows the cursor again (`\x1b[?25h`) may still end it, since the library that draws the screens restores the cursor on standard error when the process exits. Names and values read from a spec, a catalog or the project (a route of `diagram`, a version) are printed with their control characters escaped (`\x1b`), so a spec cannot move the cursor or write to the title of the window. The characters that show nothing or change the direction of a line are escaped too (`\u202e`), by every command, in its errors and in `--json`, where the value stays the same. What a command writes in a file is not changed. A screen that would be taller than the terminal is drawn once, at the end, instead of moving.

**Language.** The interface speaks English or Portuguese: `--lang`, then `AFORA_LANG`, then `LC_ALL` and `LC_MESSAGES`, then the language of the system (on macOS the first of its languages, which the `LANG` of a terminal often does not follow), then `LANG`; English otherwise. Only the words of the interface change: the problems of a spec and the messages of the commands stay as `@afora/codegen` writes them, plain and json are always English, and the line, "Simple to write. Built to hold.", stays in English.

**`--json`.** One document on standard output, whatever the command, and the exit code of the command. What the code of the project prints once a command imports it (`extract`, `diagram` of an application), even after the command is done, goes to standard error, and a wrong `--lang` is told as a document too:

```json
{
	"command": "check",
	"ok": false,
	"exitCode": 1,
	"file": "/app/afora.json",
	"issues": [
		{
			"path": ["entities", "Post", "fields", "author", "type"],
			"code": "unknown_type",
			"message": "...",
			"didYouMean": "User"
		}
	],
	"out": "",
	"err": "entities.Post.fields.author.type: [unknown_type] ...\n1 problem.\n"
}
```

`out` and `err` are what plain mode prints. `check` adds `file`, `valid` and `issues`; `generate` adds `files` (`path`, `status`, `reason`); `--help` gives `usage`, `--version` gives `packages`, and a command used wrongly gives `error` and `didYouMean` (exit `2`).

**`@afora/cli/ui`.** The interface is exported for the other command lines of afora (`create-afora`): `sessionOf(io, flags)` (the mode, the colors, the language and the width, by the rules above), `banner`, `select`, `steps` and `nextSteps`, and the pieces they are made of: `painter`, `box`, `strip`, `width`, `bannerLines`, `logoLines`, `spinner`, `layerBar`. Importing it does not load React; Ink is imported, by a dynamic import, when a screen moves or asks, which happens in rich mode only. `select` gives `undefined` outside rich mode, where there is no one to ask.

## Commands

```text
afora check [afora.json] [--out dir] [--lock afora.lock.json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
afora generate [afora.json] [--out dir] [--check] [--max-bytes n] [--timeout ms] [--lock afora.lock.json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
afora dev [afora.json] [--out dir] [--run "<command>"] [--trace] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
afora extract <file.ts>#App [--output-dir dir] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora schema lock <file.ts>#App [--out afora.lock.json] [--force]
afora schema check <file.ts>#App [--lock afora.lock.json]
afora validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
afora client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover]
afora add <formula> --to <Entity> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--options json] [--without a,b] [--access json] [--dry] [--yes] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora eject <formula> --from <Entity> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--only part] [--dry] [--yes] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora upgrade-formula <formula> [afora.json | <file.ts>#App] [--lock afora.lock.json] [--dry] [--yes] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora remove <formula> --from <Entity> [afora.json | <file.ts>#App] [--drop-keys] [--lock afora.lock.json] [--dry] [--yes] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora explain <Entity> [afora.json | <file.ts>#App] [--format text|json] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora diagram [afora.json | <file.ts>#App] [--view entities|operations|events] [--format mermaid|plantuml] [--out file] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--import key=./file.ts#name]...
afora init [--agent claude|agents|cursor|codex] [--app <file.ts>#App] [--dry-run] [--force] [--no-install]
afora models check [afora.json]
afora rag index [afora.json | <file.ts>#App] [--embedder module] [--vector-store module] [--dry-run] [--watch] [--force]
afora new package <name> --kind provider|sink|service|property|formula [--dir path] [--license]
afora mcp [--project dir] [--app <file.ts>#App] [--providers module] [--stages module] [--policies module] [--services module] [--formulas module] [--no-discover] [--probe] [--embedder module] [--vector-store module]
afora --version
afora --help
```

The flags are parsed once, with `parseArgs` of `node:util`, by the same rules for every command: `--name value` or `--name=value`, and `--` before an argument that starts with `-`. The commands, their flags and their exit codes are a stable contract; the text of the usage and of `--version` is not.

Problems print one per line to standard error as `path: [code] message`, then `N problems.` (the path is `(root)` for the spec itself).

### Catalogs

A spec names a provider, a stage, an event policy or a service that is not built in (`{ "use": "drizzle" }`, `{ "sink": "hono" }`), and a catalog says which module and export make it. `check`, `generate`, `validators`, `client`, `diagram` and `mcp` read the catalogs in two places: the packages of the project, and the catalog flags.

**Found in the packages.** A package states its entries in an `"afora"` field of its own `package.json`:

```json
{
	"name": "@afora/hono",
	"afora": {
		"stages": [
			{
				"name": "hono",
				"module": "@afora/hono",
				"export": "hono",
				"kind": "sink"
			}
		]
	}
}
```

The field holds `providers`, `stages`, `policies`, `services`, `formulas` and `queues` (the [backends of queues](jobs.md#a-queue-outside-the-database), which have no flag), each an array of the entries of the table below. `module` defaults to the package itself, and a relative `module` is a path inside the package (`"./sinks.js"` in `@acme/x` is `@acme/x/sinks.js`). `@afora/drizzle`, `@afora/dynamodb`, `@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`, `@afora/ws` and `@afora/mcp` have it, equal to the `providers` or `stages` they export. A command reads, as JSON and without importing anything (`discoverCatalog(root)` of `@afora/codegen`):

- the `"afora"` field of each package the project (the current directory; `--project` for `mcp`) lists in `dependencies` or `devDependencies` of its `package.json`, and of that `package.json` itself (a policy of the project, whose relative `module` stays relative to the output directory, as in a flag module);
- only from `<project>/node_modules`, and only a package that is really inside the project: a dependency of a dependency, a package linked from outside the project (`bun link`, a `file:` path out of it), one in the `node_modules` of a parent directory, a global install or a cache is not read;
- a formula nobody has (`unknown_formula`) names the packages of the project that were not read, for one of these reasons;
- each entry with its `package`, which `afora_catalog` of the MCP server shows.

Since nothing is imported, installing a package cannot make `check` run its code; `generate` writes an import of `module`, as it does for a flag. A field that is not an object is an `invalid_afora_field` issue, and an entry that is not `{ name, module?, export }`, or whose `module` (or `tables.module`) could leave its package or is not a package (a `..`, `.` or empty segment as in `"../../x.js"` or `"pkg/../../x.js"`, a `%`, `?`, `#`, backslash or control character, an absolute path, a URL or a scheme such as `file:`, `data:` or `node:`, a module built into the runtime such as `fs`), is an `invalid_provider_catalog`, `invalid_stage_catalog`, `invalid_policy_catalog` or `invalid_service_catalog`, `invalid_queue_catalog` issue naming the package; the entry is left out. So is a formula whose `module` is another package, or with a name that is not an identifier (`invalid_formula_catalog`). Two packages that give one name for one kind are one issue naming both, and neither is kept: give the one to use with a flag. Issues are printed and fail the command as the issues of the spec do.

**Catalog flags.** `--providers`, `--stages`, `--policies`, `--services` and `--formulas` add to what was found. An entry of a flag replaces a found entry of the same name, and the command prints `--stages: "hono" replaces the one of @afora/hono.` to standard error. `--no-discover` reads only the flags. Each flag takes the path of a module (relative to the current directory) that exports `providers`, `stages`, `policies` or `services`, or a default export, as an array:

| Flag          | Exports                                                          | Built in            |
| ------------- | ---------------------------------------------------------------- | ------------------- |
| `--providers` | `providers`: `{ name, module, export, tables? }[]`               | `inMemory`          |
| `--stages`    | `stages`: `{ name, module, export, kind? }[]`                    | `select`, `openapi` |
| `--policies`  | `policies`: `{ name, module, export }[]`                         | `publishEvents`, `outboxEvents` |
| `--services`  | `services`: `{ name, module, export, description?, options?, methods? }[]` | None                |
| `--formulas`  | `formulas`: what `formulaEntriesOf(catalog, { module, export })` gives, experimental | The [standard formulas](formulas.md#standard-formulas) |

`module` is a package or a path relative to the output directory, and `export` is the factory (for a service, the builder that gives the factory). The `options` of a service entry is the JSON Schema its options are checked against. A provider with `tables` (`{ export, module?, dialect }`, as `drizzleCatalogOf` of `@afora/drizzle` gives) also has its tables generated from the entities stored through it, in `schema.ts` (one dialect) or `schema.<dialect>.ts` (several; `postgres` is `schema.pg.ts`). A module that does not export an array fails with `<path> must export <key> (or a default export): an array of { name, module, export }.` See [afora.json](afora-json.md#catalogs-providers-stages-event-policies-and-services).

### afora check

Validates the spec and writes nothing.

- **Argument.** The spec file; `afora.json` in the current directory when left out. A spec that `extends` others is resolved first.
- **Flags.** The four catalog flags and `--no-discover` ([Catalogs](#catalogs)).
- **Output.** `<absolute path> is valid.` and exit `0`; or the issues and exit `1`. A file that cannot be read or parsed prints `Cannot read <path>: ...` and exits `1`.
- **Warnings.** What [`specWarnings`](../packages/codegen/README.md#api) finds is printed to standard error before the rest, one line each, `warning <path>: [code] message`, and never changes the exit code: a valid spec with warnings exits `0`. `--json` lists them in `warnings`, beside `issues`, and as with `issues` the field is always there for `check` and, for `generate`, only when there are warnings. The [notes](reference/spec-issue-codes.md#notes) on what was derived are printed and listed with them. The rules are in [Spec issue codes](reference/spec-issue-codes.md#warnings).
- **`--out dir`.** Where `generate --out dir` wrote the code: the files of the remotes are compared there.
- **Formulas, experimental.** It compares each formula an entity applies with what `afora.lock.json` accepted, beside the spec or at `--lock`. Another version is a `formula_version_changed` issue with the list of what changed, and one the lock does not have is only a warning, `formula_not_recorded`. A lock that does not say something the package tells now is that warning too. `afora generate` prints both as warnings. See [Versions](formulas.md#versions).
- **Remotes.** When the spec has [`remotes`](afora-json.md#deployed-applications-as-services), it also reads the pin beside it (`afora.remotes.lock.json`) and never the network: a missing or stale pin, or one edited by hand (its sha256 no longer matches its document), is an issue (`remote_unpinned`, `remote_pin`), and each file of a remote that differs from what the pinned document gives is printed as a diff (`--- <path> (on disk)`, `+++ <path> (from the pin)`). Either exits `1`.

```bash
bunx afora check
bunx afora check specs/blog.afora.json --stages ./stages.ts
```

### afora generate

Validates the spec like `check`, then writes the TypeScript. Its warnings are printed as `check` prints them and do not stop it.

- **Argument.** The spec file, `afora.json` by default.
- **`--out dir`.** Where to write, replacing `output.dir` of the spec. Both are relative to the directory of the spec file.
- **Catalog flags.** As in `check`, with `--no-discover`.
- **Remotes.** For each of [`remotes`](afora-json.md#deployed-applications-as-services), it reads the contracts document (with `client --from <url>`, the only commands that read the network), refuses one with code (`remote_code`), writes `remotes/<name>.contracts.ts` and `remotes/<name>.ts` (a `remoteServiceOf` service) under the output directory, binds it in `application.ts`, and writes the pin, `afora.remotes.lock.json`, beside the spec (`wrote <path>` when it changed). A use case of a remote that a client cannot call is printed as `skipped <path>: [code] message`, a warning. A pin that is a symbolic link or leaves the directory of the spec is refused, before anything is read, and nothing is written. With `--check`, a pin that no remote needs any more is `stale`. A URL is `https:`, or `http:` to the machine itself; a redirect is followed only to the same origin. A document that cannot be read, is refused or is invalid exits `1`, and nothing is written, no file and no pin.
- **`--max-bytes n`, `--timeout ms`.** The most bytes read for a remote document (`1000000` by default) and the most milliseconds for its whole answer (`30000`). Not whole numbers above 0: exit `2`.
- **`--check`.** Writes nothing, and reads the remotes from the pin, not the network. Each file that `generate` would write or remove is printed as `stale <path>`, and the exit code is `1`; when there is none it prints `The generated files are up to date.` and exits `0`. It is the check that the committed code is what the spec gives, without git.
- **Output.** One line per file, `wrote <path>` or `removed <path>`, or `Everything is up to date.` when nothing changed. Exit `0`.
- **What it touches.** It overwrites and removes only files that start with the generated banner, so rerunning it is safe and a file you wrote by hand is never replaced. A file that exists without the banner, is not a regular file, is a symbolic link, or would resolve outside the project is refused: nothing is written, each is printed as `refused <path>: <reason>`, and the exit code is `1`.

```bash
bunx afora generate --stages ./stages.ts
bunx afora generate afora.json --out src/domain
```

### afora dev

Watches the spec and does what `check` and `generate` do on each change, and, with `--run`, restarts the command that serves the code. It is the loop of working from a spec in one terminal: edit `afora.json` (by hand, or through `afora_spec_upsert` of the MCP server), and the code and the server follow.

```bash
bunx afora dev
bunx afora dev --run "bun --hot src/server.ts"
bunx afora dev --run "bun src/server.ts" --trace
bunx afora dev specs/afora.json --out src/domain --run "node dist/server.js"
```

- **What it watches.** The spec, every spec it `extends` by a path (at any depth), the modules of the catalog flags, the `package.json` of the project (where the catalogs of the packages come from, [Catalogs](#catalogs)) and, when the spec has `remotes`, their pin. It watches the directory of each file, so an editor that writes a temporary file and renames it over the spec is seen, and it gathers a burst of changes (100 ms) into one.
- **On a change**, in order: `loadSpec`, `checkSpec`, `generate` and `writeGenerated` of `@afora/codegen`, as `check` and `generate` run them, with the same catalogs. An invalid spec prints its problems as `check` does (`path: [code] message`, then `invalid (3 problems)`), writes nothing and keeps the command running on the code it has. A file `generate` would refuse (one without the generated banner) prints `refused <path>: <reason>`, nothing is written, and the command is not restarted. The documents of `remotes` are read from their pin, never from the network: `afora generate` reads and pins them.
- **`--run`.** The command is started once at the beginning and restarted after a generate that wrote or removed a file; when nothing changed on disk (`Everything is up to date.`) it keeps running. It is run by the shell of the platform as written: it is your own command line, never built from the spec. It runs in a process group (and session) of its own, and is stopped with SIGTERM to that group, then SIGKILL after 5 seconds, so a process it started does not outlive it, also when the command itself has already exited. Ctrl-C, SIGTERM and a closed terminal (SIGHUP) stop it before `dev` ends, and an error that ends `dev` kills the group. When it exits by itself, `dev` says so and starts it again after the next change that writes a file.
- **`--trace`.** With `--run`, prints each request that the command handles to standard error, as a tree with the name, the outcome and the duration of every [span](tracing.md): the output, the command, the use case, its steps, the repositories, the services and the event handlers. It needs no change in the application. One that declares a `trace` uses its own, and nothing is printed. It works through the variable `AFORA_DEV_TRACE=1`, which `dev` gives the command, and never with `NODE_ENV=production`. No value of a request is printed.
- **Output.** One line per event: `changed afora.json`, `wrote <path>`, `removed <path>`, `refused <path>: <reason>`, `invalid (N problems)`, `restarted <command>`, and `warning <path>: [code] message` for each warning and [note](reference/spec-issue-codes.md#notes), told again only when they change. In a terminal the lines are marked and colored; with `--json`, each is one JSON object on its own line (`{"event":"wrote","path":"src/domain/entities.ts"}`).
- **The project.** It reads and watches only the directory of the spec and what is under it: a catalog module outside it exits `1` at the start, and an `extends` that resolves outside it is refused (`refused extends <ref>`) and nothing is generated until the spec changes. In a workspace (a `package.json` above the project with `workspaces`, or a `pnpm-workspace.yaml`), an `extends` that names a package may resolve anywhere inside the workspace, so a package hoisted to its `node_modules` or linked from another of its packages is followed; a relative path out of the project is still refused.
- **Catalog modules** are imported again when they change, each time as a new module: the runtime keeps every copy until `dev` ends, and a module they import is not imported again. Restart `dev` after many changes to a catalog, or when a file a catalog imports changes.

Exit `0` on Ctrl-C (or SIGTERM), once the command is stopped; `1` when there is no spec to read or a catalog module is outside the project; `2` for a command used wrongly. It runs on Node >= 22 and Bun.

### afora extract

Prints the `afora.json` of an application written in TypeScript.

- **Argument.** `<file.ts>#ExportName`: the file and the name of an exported application (an object with `describe()`). Without `#` it exits `2`; a file that does not export one prints `<path> does not export an application named <Name>.` and exits `1`.
- **`--output-dir dir`.** Sets `output.dir` in the printed spec.
- **`--import key=./file.ts#name`.** Repeatable. Maps something a spec cannot describe to the export it is imported from: a provider made without `providerOf` (`provider`, `repositories.<Name>.provider`, `providers.<key>`), a hand-written use case (`useCases.<Name>`), the `run` function of a steps use case (`useCases.<Name>.run.<name>`), a command handler (`commands.<Name>.events`, `commands.<Name>.onEventError`), a publisher (`publishers.<key>`), a service factory made without `serviceFactoryOf` (`services.<name>`), a stage written by hand (`outputs.<Name>.pipe.<index>`) or an upgrade step (`entities.<Name>.upgrade.<n>`). A value that is not `key=value` is an error.
- **`--formulas module`, `--no-discover`.** The formulas of packages the spec may name, as in `check` ([Catalogs](#catalogs)). An entity with a formula that is neither one of them nor a standard one stops the command.
- **Output.** The spec as JSON on standard output (tab indented), so redirect it: `> afora.json`.
- **Runtime.** It imports your file: run it with Bun, or Node >= 22.18 (type stripping on by default) for TypeScript files. `bunx` alone runs the command on Node, hence `bunx --bun`; Node also asks for the extension in each relative import, which the generated code does not write.

```bash
bunx --bun afora extract src/app.ts#App > afora.json
bunx --bun afora extract src/app.ts#App --import provider=./db.ts#provider > afora.json
```

### afora validators

Writes validators for a client: one module per property, blueprint, record and entity, and per inline input and response of a use case, which parse as `@afora/core` does without loading it or TypeBox. See [Validators for a client](client-validators.md).

- **Argument.** The spec file (`afora.json` by default), or `<file.ts>#ExportName` for an application written in TypeScript, whose spec is read as `extract` reads it.
- **`--out dir`.** Where to write. `<output.dir>/validators` of the spec by default. Relative to the directory of the spec file, or to the current directory for an application.
- **`--allow-skipped`.** Exits `0` even when a declaration has no validator.
- **Catalog flags.** As in `check`, with `--no-discover`.
- **Output.** As `generate`: `wrote <path>` per file, or `Everything is up to date.`, and `refused <path>: <reason>` with exit `1` for a file without the banner. Then each declaration it could not write, `skipped <path>: [code] message` (an opaque property, a field that holds a record, a schema the runtime does not check...), then `N declarations have no validator.` (`1 declaration has` for one) and exit `1`, or `0` with `--allow-skipped`. An invalid spec is reported as in `check`, nothing written, exit `1`.

```bash
bunx afora validators --out web/src/validators
bunx afora validators src/app.ts#App --out web/src/validators --allow-skipped
```

### afora client

Writes a typed client of the use cases of a spec, or of the contracts a running server serves (the [`contracts` option](outputs.md#serving-the-contracts) of the HTTP sinks): `contracts.ts`, with one `contractOf` per use case and the blueprints, records, entities and exceptions it names, and `client.ts`, whose `client({ transport })` is [`clientOf`](use-cases.md#calling-a-contract) of them all. Both import only `@afora/core/client`.

- **`--from`.** An `http://` or `https://` URL, or a spec file. A URL is fetched with `accept: application/json` and read as data: nothing is loaded or run from it, and a document read from a URL cannot `extends` another spec. A URL is `https:`, or `http:` to the machine itself (any other host exits `1`), and a redirect is followed only to the same origin, as for the remotes of `generate`. A file is read as `check` reads it, with what it extends.
- **`--out dir`.** Where to write, relative to the current directory. `src/client` by default.
- **`--max-bytes n`.** The most bytes read from a URL, counted as they arrive, with or without a `content-length`. `1000000` (1 MB) by default. The body is asked for without encoding (`accept-encoding: identity`), and one that comes compressed is refused.
- **`--timeout ms`.** The most milliseconds to wait for the answer of a URL and its whole body. `30000` by default.
- **Catalog flags.** `--providers`, `--stages`, `--policies` and `--services`, as for `generate` ([Catalogs](#catalogs)): the spec is validated with them.
- **`--allow-skipped`.** Exits `0` even when a use case is not written.
- **What it writes.** Each use case with a `route`, with its `input`, `response`, `errors`, `description`, `tags` and `deprecated` (not its `access`, which the server enforces). A record or an entity is the blueprint of its JSON, as the server sends it: an entity with `id`, `createdAt`, `updatedAt` and `deletedAt` (and `version`, `expiresAt` when it has them), and a key the record declares sensitive as the mask (text, or any JSON for an object or a list). A `password` is text: the server checks and hashes it. An exception is `exceptionOf` with its name and layer, so a problem that names it is raised as it.
- **Output.** As `generate`: `wrote <path>` per file, or `Everything is up to date.`, and `refused <path>: <reason>` with exit `1` and nothing written. Then what it left out, `skipped <path>: [code] message`: a standard use case (`client_generic`), a use case without a route (`client_no_route`), a response that is a list of values other than objects (`client_list_response`), and the keys the `plugins` of a record add (`client_plugins`; the record is written without them, so the client rejects a response that holds them). Then `N declarations are not in the client.` (`1 declaration is` for one) and exit `1`, or `0` with `--allow-skipped`. The files are written either way: the exit code is what tells CI that something is missing.
- **Failures.** A URL that cannot be fetched, an answer that does not end within `--timeout`, that is not a 2xx, that is larger than `--max-bytes`, that is not JSON, that has `extends` (`invalid_extends`), that holds code where the spec gives a key that meaning (`remote_code`, as for [remotes](afora-json.md#deployed-applications-as-services)), or that is not a valid spec (its issues are printed as `check` prints them) exits `1` and writes nothing. A redirect to another origin, an `http:` URL to another host and a URL holding a user or a password exit `1` too. A `--from` with a scheme other than `http` or `https` (`ftp://`, `file://`) exits `2`.

```bash
bunx afora client --from https://api.example.com/.afora/contracts --out web/src/api
bunx afora client --from afora.json
```

### afora schema

Writes and checks the [schema lock](schema-evolution.md#the-lock), `afora.lock.json`, which records the shape of each entity of an application.

```bash
bunx --bun afora schema lock src/app.ts#App            # write afora.lock.json; commit it
bunx --bun afora schema check src/app.ts#App           # in CI
```

Both import your file, as [`extract`](#afora-extract) does. `bunx` alone runs them on Node, which does not resolve the relative imports of the generated code, hence `--bun`.

**`schema lock <file.ts>#App`**

- **`--out file`.** The lock to write. `afora.lock.json` in the current directory by default.
- **`--force`.** Writes even when a change needs a declaration the code lacks.
- **Behavior.** It compares the application with the lock that is there. When a change needs a `fill`, `renamedFrom`, `previousNames` or `upgrade` step that the code does not declare (or an entity needs a higher `schemaVersion`), it prints each change, the stubs to add to the options of `entityOf`, and `Not written: declare what the changes need, or pass --force.`, and exits `1`. Otherwise it writes the file, prints `wrote <path>` and exits `0`.

**`schema check <file.ts>#App`**

- **`--lock file`.** The lock to compare with. `afora.lock.json` in the current directory by default.
- **Behavior.** Exits `0` and prints `<path> is up to date.` when the lock matches. It exits `1` when the lock does not exist (`<path> does not exist: write it with afora schema lock.`), when it is stale (each change is printed, then `<path> is stale: N changes; update it with afora schema lock.`), when a declared change is not satisfied, when an entity of the lock is gone without `previousNames`, or when a `schemaVersion` went down. For each missing step it prints a stub to paste into `entityOf`.

`app.start({ lock })` runs the same check in the process, and refuses to start with `SchemaLockMismatch`. See [Schema evolution](schema-evolution.md).

### afora diff

Compares the API of two versions, and says whether each change lets more callers through. It is `diffApi` of the [package](../packages/codegen/README.md#api).

- **Arguments.** `<old> <new>`: two spec files, each valid and read with what it `extends`, which must be valid too, or two JSON files of `app.describe()`. The two must be of the same kind.
- **What it lists.** Operations (`<Command>.<operation>`) added, removed and changed; outputs, repositories, teams, fields, formulas and every other declaration that differs. A renamed operation is one removed and one added, and is also compared with what it was (`C.old -> C.new`), paired by its use case, else its route, else its standard use case and repository.
- **Effect.** Each change is:
  - `weaker`: more callers, or more data, get through. An access that went from declared to public or to none; a lost scope, owner, verified email requirement, context key, tenant or limit (limits that count the same thing over different windows are told apart), or a looser limit; the option `owner`, `verified`, `attempts`, `sessions` or `team` of a standard use case removed; an operation added, or newly served, with no `access`; an output that no longer requires one; a repository that lost its `scope`; a role of a team that gained a scope; a key that is masked no longer, because it left `sensitive` or its property type no longer masks it.
  - `stronger`: fewer get through: the same, gained. An `access.context` key gained is `unknown`, not `stronger`: it may carry who calls rather than restrict it.
  - `neutral`: one of the changes listed below, none of which lets a caller do more.
  - `unknown`: **everything else**, so also every change the command does not know. It fails `--fail-on weaker`. An added operation that is public is one (unless it renames another), and so is one that opens a use case there was and nothing served, or that was served with an access the new one does not keep; a newly served operation is one, whatever its access, and so are an added formula (told in one line with what it gives), a formula on both sides whose record plugin is not the same (told on the entity), an added or changed subscription, job or schedule, which run with no caller, another `import`, a changed `provider`, `transaction`, `deletion`, `expires` or `context`, a field a response or a view did not show, a response of another shape (a value that became a list, a text that became `json`, a field that became optional or required, a property of `describe()` whose schema differs), a repository without the `scope` another of its entity has, a repository with `parents` added or removed while the parent stays, and a tag where a stage of an output that serves the operation is code.
- **What is `neutral`.** Only:
  - a `description`, `tags` or `deprecated` of a declaration, and the `title`, `version`, `description`, `info`, `servers` and `tags` of a sink (tags that make an operation newly served are `unknown`);
  - the errors a use case says it may throw, an exception added or removed, and the `statuses` of an output for an exception that is new. An error is not nothing: declaring an exception sends its message to the caller, so read the message of a new one;
  - the `actions` of a repository (nothing opens until an operation uses one, which is reported) and an index added;
  - a field removed from a view or a response;
  - an added operation served with an `access` that is not public, reported with that access, and what only such operations reach (their entities, views and blueprints). A new operation is otherwise ordinary work; one that renames another is compared with it, and one that uses (itself or through `dependencies`) a use case there was must ask at least what that one was served with, be served only by outputs that served it, and not call through `dependencies` one served with `owner` or `limits`. The jobs it enqueues and the subscriptions to the entities it may write count as what it uses;
  - a renamed operation that differs in nothing else;
  - an operation or an output removed, an operation no longer served, and an added operation that no output serves or added output (what it serves is reported operation by operation);
  - an entity, record, blueprint, view, property, service or repository removed, or added when nothing else that is served or runs reaches it;
  - the steps of a use case, when every old step is still there, in order, only `ensure` and `build` steps were added, after those that check, and a `return` with no `when` gives at most what it gave.
- **What is not followed.** A new operation is compared with what it calls, enqueues and raises events for, as far as the declarations say: what hand-written code enqueues or writes, and a write a delete cascades to, are not followed.
- **Nested types.** A response is compared by what it shows, each pair of nested types once. What differs is told at the first path that reaches it, and another path to the same pair is one line that names the first: `what "shipping" shows changed as "billing" did`.
- **Notes.** Code cannot be compared: a use case with hand-written code on both sides is named in a `note:`, and so are hand-written stages.
- **`--fail-on`.** `weaker` fails on `weaker` and on `unknown`; `any` fails on any change. Without it the command only reports.
- **`--format`.** `text` (the default), a line for each change, weakest first; `json`, `{ "changes": [{ "effect", "type", "subject", "name", "detail" }], "notes": [] }`.
- **Catalog flags.** As in `check`.
- **Exit.** `0` compared and nothing refused; `1` `--fail-on` refused a change; `2` nothing was compared: wrong usage, a file that cannot be read, an invalid spec, one that extends an invalid spec, or two files of different kinds.

```bash
bunx afora diff base/afora.json afora.json --fail-on weaker
```

See [Refuse weaker access in CI](recipes/api-diff.md).

### afora add

Experimental. Shows what a [formula](formulas.md), a standard one or one of an installed package ([Catalogs](#catalogs)), would give an entity, then writes it in `afora.json` once you confirm.

- **Arguments.** `<formula> --to <Entity>`, and the spec (`afora.json` by default).
- **What it shows.** First, each operation that anyone may call (`OPEN`), that gives rights by its options, as the `token.scopes` of a login (`GRANTS`), that writes values the caller does not choose, as the `values` of a `register` (`SETS`), that any signed in caller may use on the rows of another (`NO OWNER`), that needs an access (`NEEDS AN ACCESS`), or that no command of this spec serves (`NOT SERVED`; a spec that extends it may, so run `afora check` on each). Then the keys, the use cases with their route, who may call them, what makes them and their options, those that open something first, the standard operations it changes, indexes, events, jobs, subscriptions and views, each with the option it comes from when there is one; what [rows already stored](formulas.md#standard-formulas) lack; what else changes in the API, as `afora diff` tells it; and the lines that change in the file.
- **`--access`.** Who may call each use case, by its name: `--access '{ "publish": { "scopes": ["editor"] } }'`. Nothing is written while one has none. A resource with one access for all of it is not changed: write one for each operation there first.
- **`--options` and `--without`.** The options of the formula, as a JSON object, and the parts to leave out, separated by commas.
- **`--dry` and `--yes`.** `--dry` never writes. In a terminal the command asks before it writes; elsewhere it writes only with `--yes`. The code comes from `afora generate`, which it does not run.
- **An application in TypeScript** (`src/app.ts#App`). It prints what to write, and changes no file.
- **`--format json`.** `{ "written", "formulas", "api", "issues", "valid", "edits" }`, with no question asked.
- **Exit.** `0` written, or shown with `--dry`; `1` nothing was written, or the formula cannot be applied; `2` wrong usage.

```bash
bunx afora add publishable --to Post --access '{ "publish": { "scopes": ["editor"] }, "unpublish": { "scopes": ["editor"] } }' --dry
```

### afora eject

Experimental. Writes what a formula gives an entity as declarations of `afora.json`, once you confirm, and generates the code again. The application of that spec stays the same: `describe()` before and after differs only in who gave each part. See [Writing a formula out](formulas.md#writing-a-formula-out).

- **Arguments.** `<formula> --from <Entity>`, and the spec (`afora.json` by default).
- **`--only`.** One use case, or one standard operation, of the formula. The rest of it stays, with that part in `without`.
- **Code around a part.** A part with something in `replace`, `before` or `after` is not written out: the command says what to take out first. See [Replacing a part](formulas.md#replacing-a-part).
- **It goes one way.** What is written is yours, and a newer version of the formula no longer changes it. The command says so before it writes. Stored data is not touched.
- **Specs that extend this one.** Before it asks, and with `--dry` and `--yes` too, it names what they no longer get in resources of their own. It reads each `afora.json` under the repository (else the workspace, else the current directory when the spec is in it, else the directory of the spec) that extends this one, at any depth, and writes nothing when one would not stay the same. A file that is a link is read where it points; a linked directory, `node_modules`, `dist`, `build`, `coverage` and directories that start with a dot are not read. A spec with a `.git` of its own, as in a submodule, is a repository by itself, so nothing above it is read. One it could not compare is only named, and for an application in TypeScript none is read.
- **`--dry` and `--yes`.** As in `afora add`.
- **A file in the way.** When `generate` would refuse a file written by hand, nothing is written, the spec included. A spec with `remotes` is written, and `afora generate` writes the code.
- **An application in TypeScript.** It prints the declarations to paste, and changes no file.
- **Exit.** `0` written, or shown; `1` nothing was written; `2` wrong usage.

```bash
bunx afora eject publishable --from Post --only publish
```

### afora upgrade-formula

Experimental. Shows what the installed version of a formula changes in the application, since the version `afora.lock.json` accepted, and accepts it once you confirm. See [Versions](formulas.md#versions).

- **Arguments.** `<formula>`, and the spec (`afora.json` by default).
- **What it shows.** First what lets more through (`WEAKER`, `UNKNOWN`), as [`afora diff`](#afora-diff) tells it, and the rows that would not be read (`ROWS`). Then the keys, the indexes and what else changes in the formula, and the rest of the API.
- **Code around a part.** `AROUND` names each [replacement or hook](formulas.md#replacing-a-part) of the application, to compare with the new version.
- **What it writes.** Only the entry of that formula in the lock. `afora generate` writes the code. A formula with no entry is recorded as it is.
- **`--lock`.** Another lock file; by default the one beside the spec, and in the current directory for an application in TypeScript.
- **`--dry` and `--yes`.** As in `afora add`. A spec that is not valid with the new version is not accepted, and its issues are printed.
- **`--format json`.** `{ "written", "formula", "from", "to", "api", "changes" }`, with no question asked. When the API cannot be compared, `notCompared` says why, and `access` what lets more through in the parts of the formula.
- **Exit.** `0` accepted, shown with `--dry`, or with nothing to accept; `1` not accepted; `2` wrong usage.

```bash
bunx afora upgrade-formula publishable --dry
```

### afora remove

Experimental. Takes a formula out of an entity of `afora.json`, once you confirm, and generates the code again. See [Taking a formula out](formulas.md#taking-a-formula-out).

- **Arguments.** `<formula> --from <Entity>`, and the spec (`afora.json` by default).
- **What it shows.** What lets more through without the formula, as when the `owner` of an `update` goes, then what the entity loses, what it keeps, and what nothing takes the place of.
- **`--drop-keys`.** Takes the keys of the formula out too. It changes no table: in a database with columns, drop those of the keys in a migration of your own before you deploy (see [Taking a formula out](formulas.md#taking-a-formula-out)). Without it, the record plugins the formula applied stay in `plugins`, with their data.
- **What it refuses.** A removal that would leave the spec invalid, such as an index of yours on a key that goes: it names it, and writes nothing.
- **The lock.** The entry of the formula goes once no entity has it.
- **`--dry` and `--yes`, and an application in TypeScript.** As in `afora eject`.
- **Exit.** `0` written, or shown; `1` nothing was written; `2` wrong usage.

```bash
bunx afora remove publishable --from Post --dry
```

### afora explain

Experimental. Lists each part of an entity, and of what serves it, with where it comes from: written here, a plugin, a resource, or a formula with its version and option. A use case of a formula is listed with what makes it and its options. One of a formula that is replaced, or has a hook, says so, with what is wider than the formula.

- **Arguments.** `<Entity>`, and the spec or `<file.ts>#App`.
- **`--format`.** `text` (the default) or `json`, `{ "entity", "parts": [{ "kind", "name", "from", "detail" }] }`.
- **Exit.** `0` listed; `1` the spec is not valid or has no such entity; `2` wrong usage.

```bash
bunx afora explain Post
```

### afora env

Lists the environment variables the spec declares: the fields of its `environments`, and each `{ "env": "NAME" }` a credential is read from (token secrets, remotes, service and provider options), with those of the specs it extends. It prints names, whether each is required and where it is declared, and never a value, neither of the machine nor a default of the spec.

- **Argument.** The spec file, `afora.json` by default.
- **`--format`.** `list` (the default); `dotenv`, one `NAME=` line with a comment for each, as a template for a platform; `json`, an array of `{ "name", "required", "from" }`.
- **Catalog flags.** As in `check`.
- **Output.** Sorted by name. Exit `0`; `1` for an invalid spec; `2` for an unknown format.

```bash
bunx afora env
bunx afora env --format dotenv > .env.example
```

It reads the spec, not the code: a variable that hand-written code reads from `process.env` is not listed.

### afora diagram

Prints a diagram of the application as text, Mermaid or PlantUML, from the spec or from the code. It is `diagramOf` of the [package](../packages/codegen/README.md#api).

- **Argument.** The spec file, `afora.json` by default, or `<file.ts>#ExportName` to read an application through `extract` (it imports the file, as `extract` does). A spec and the application generated from it give the same diagram.
- **`--view`.** `entities` (the default): entities and records, their keys with unique ones marked `UK` and sensitive ones marked `sensitive`, never with a value or an example, and the relations between them. `operations`: outputs, commands, use cases with their declared route and access, and the repositories, use cases, environments, services and errors each one uses. `events`: entity events, the commands whose `events` (a policy, a handler or `manual`) takes them, and the publishers they reach; empty without events.
- **`--format`.** `mermaid` (the default) or `plantuml`.
- **`--out file`.** Writes the diagram to the file and prints `wrote <path>`; without it the diagram goes to standard output.
- **Catalog flags and `--import`.** As in `check` for a spec file, and as in `extract` for an application.
- **Output.** Deterministic: names sorted, no dates, so the file can be committed and compared in CI. The names of the nodes are not part of the contract; the views and the flags are. Exit `0`; `1` for an invalid spec (its issues are printed as `check` prints them) or a file that does not export the application; `2` for an unknown view or format.

```bash
bunx afora diagram --view operations > docs/operations.mmd
bunx afora diagram src/domain/application.ts#App --format plantuml --out entities.puml
```

### afora rag index

Keeps `.afora/rag/index.json`, an index of the [chunks of the project](rag.md#chunks-of-a-project), in step with it, embedding only what is new or changed. It needs `@afora/rag`, an optional peer, and is experimental, like that package. The format of the file, and what a change re-embeds, are in [The index](rag.md#the-index).

- **Argument.** The spec file, `afora.json` by default, or `<file.ts>#ExportName` to read a built application, which is imported and described in a process of its own. A spec that does not validate changes nothing. The index is written beside the spec, or in the current directory for an application.
- **`--embedder module`.** A module whose default export, or `embedder`, is an `Embedder`, or a function that gives one. Without it the index has no vectors, which is enough to search by words. An index that has vectors is not replaced by one without them unless you pass `--force`.
- **`--vector-store module`.** A module whose default export, or `vectorStore`, is a `VectorStore` of your own, or a function that gives one; it needs `--embedder`. The vectors go there and the file keeps the hashes, and says that a store holds them and with which embedder: a run without the store is refused, since the store would be left behind, unless you pass `--force`. An empty store is filled. A store claimed by another embedder, or with ids this index did not write, is refused and left as it is, since it may be that of a running application; `--force` clears it.
- **`--dry-run`.** Says how many chunks would be embedded, removed and kept. It embeds nothing and writes nothing: the number to know before you spend on a paid model.
- **`--watch`.** Runs again after each change of a source file under the directory of the project that changes the chunks, until you stop it; the run in progress is finished first. A run that fails says why and the watch goes on: one that had reached the model or the store is tried again at the next change of the chunks. `--force` is for the first run. When the directory can no longer be watched, it says why and exits `1`.
- **`--force`.** Embeds everything again: also over an index that is broken or of another format.
- **Output.** One line: what was embedded, removed and kept, after a line that says why when everything was embedded again. With `--json`, one document with `embed`, `remove`, `keep`, `reason`, `vectors`, `dryRun` and `index`. The catalogs of the packages of the project are found, as in [Catalogs](#catalogs); the catalog flags are not taken. Exit `0`, `1` on a failure and `2` on a misuse.

```bash
bunx afora rag index --embedder ./embedder.ts --dry-run
bunx afora rag index --embedder ./embedder.ts --watch
bunx afora rag index src/domain/application.ts#App
```

Add `.afora/` to your `.gitignore`. One run at a time writes the index, and one that is killed is made good by the next. A `.afora` that is a link to a place outside the project is refused.

### afora init

Sets up an agent for the project in the current directory: the MCP entry of its client, a short block of instructions, an `afora:check` script, and the packages of afora. `bunx @afora/cli init` (or `npx @afora/cli init`) runs it in a project that has none of them, an empty directory included. It installs from the network unless you pass `--no-install`, and `--dry-run` shows everything first. To start from a tested project instead, use [`create-afora`](#start-a-project-create-afora).

| `--agent` | Detected from | MCP entry | Instructions |
| --- | --- | --- | --- |
| `claude` | `CLAUDE.md` | `.mcp.json` | a block in `CLAUDE.md` |
| `agents` | `AGENTS.md` | none: add it to the client | a block in `AGENTS.md`, for the clients that read it |
| `cursor` | `.cursor` | `.cursor/mcp.json` | the rule `.cursor/rules/afora.mdc` |
| `codex` | `.codex` | `.codex/config.toml` | a block in `AGENTS.md` |

- **`--agent`.** Sets up that client, whatever files are there. Each MCP entry is `afora`. Codex reads the `.codex/config.toml` of a project once the project is trusted.
- **Detection.** Without `--agent`, the files of the project tell the client. One found: it is set up. Several: in a terminal `init` asks for one or all of them, and elsewhere (a script, CI, `--plain`, `--json`) it sets up all of them, in one plan, so a file refused for one writes nothing for any. None: in a terminal it asks, and elsewhere it exits `2`. `.codex` with `AGENTS.md` is one client, `codex`, as Codex reads both. Nothing is detected in the home directory (also when it is reached through a link), whose `.cursor` and `.codex` are your own settings.
- **The MCP entry.** It runs `bunx @afora/mcp --project .` when `bunx` is on the `PATH`, and `npx -y @afora/mcp --project .` when only `npx` is; with neither, the `bunx` form. Both are entries of `init`: a later run leaves the one that is there when its command is on the `PATH`, and otherwise replaces it with the one that is, without `--force`.
- **An empty folder.** One that holds nothing but `.git`, `.gitignore`, `.gitattributes`, `README.md`, `LICENSE` and the files of the clients also gets a `tsconfig.json` (strict, `src`), in the same plan, and `typescript` as a development dependency, so that `generate` type-checks from the first time. A later run completes what a failed or skipped install left: it goes by a `package.json` that holds only what `init` and its install wrote, or by the `tsconfig.json` that `init` wrote. Any other folder is a project of yours, and gets neither.
- **The instructions.** At most 8 lines, the same in every file and in the MCP server: the calls that create and change the application, never to edit the generated code, when to read `afora_docs`, and, with an `afora.json`, to run the `afora:check` script before finishing. Their text is not part of the contract.
- **The install.** After the files are written, `init` adds what `package.json` does not list: `@afora/core` and `typebox` as dependencies, `@afora/cli` and `@afora/mcp` as development ones, the packages of afora at the version of the `afora` that runs. It uses the package manager of the project (the `packageManager` field, the lockfile or `pnpm-workspace.yaml`, in the directory and, inside a git repository, up to its root), else the one that ran `afora`. At the root of a workspace it adds the flag the manager asks for there (`-w` for pnpm, `-W` for Yarn 1). The install uses the network, and changes `package.json` and the lockfile. It prints each command before running it. When one fails, the files stay, the commands left are printed, and it exits `1`. `--no-install` skips it; a project that lists them all installs nothing. `afora-codegen init` never installs.
- **The `afora:check` script.** `afora check && afora generate --check` in `package.json` (created when there is none), with `&& afora schema check "<file.ts>#App"` when `--app` names the application; a later run without `--app` keeps it. It runs the command that ran `init`: `afora` from `@afora/cli`, `afora-codegen` from `afora-codegen init`, except that a project whose `package.json` lists `@afora/cli` always gets `afora`. A script `init` wrote with the other one is rewritten without `--force`. `generate --check` fails when a generated file differs from the spec, so the script catches an edited or stale generated file. A `check` script of the project is never read or changed.
- **Existing files.** JSON and `.codex/config.toml` are edited as text: `init` adds or changes its own keys, and the rest of the file keeps its bytes (the other servers, the layout, the line endings, the comments of the TOML). An `afora` entry that already runs the same command is left as it is, with whatever else it sets (`env`, `type`). The instructions sit between `<!-- afora:begin ... -->` and `<!-- afora:end -->`, so a second run replaces only that block and leaves the rest of the file as it is. A file needs none of these markers, or one of each in that order, with no other marker between them. A marker counts when it is alone on its line, so your text can name one. The block belongs to `init`: what is written inside it is replaced on each run, with or without `--force`, so keep your own text outside the markers. Running it again changes nothing and prints `unchanged <path>`.
- **`--force`.** An `afora` entry or an `afora:check` script that someone changed is refused without it (`refused <path>: ... pass --force to replace it`, nothing written, exit `1`); with it, init replaces them and only them: of an entry, its `command` and `args`, so that its `env` and the other keys stay (an entry of a JSON file that is reached by URL is replaced, and keeps its `env` alone). A file that is not valid JSON (comments included), a JSON file where a key `init` writes under is there twice, a `.codex/config.toml` that init cannot read or that sets `mcp_servers` in another form than `[mcp_servers.<name>]` tables (an inline table, dotted keys) or `afora` as a server reached by URL, or markers that are not one pair in order, each alone on its line, is refused even with `--force`.
- **`--dry-run`.** Writes and installs nothing, and prints each file it would create, what it would set in each file it would update, and each install command it would run. With `--json`, the document has `install`: `{ commands, status, error? }`, `status` being `installed`, `up-to-date`, `dry-run` or `failed`. The text that is already in a file is not printed, as it may hold credentials (the `env` or `headers` of another server).
- **What it touches.** Only those files, inside the current directory, and what the package manager changes when it installs. A file that is a symbolic link to another file of the project (`CLAUDE.md -> AGENTS.md`) is written through the link, to its target. A file that is not UTF-8, one that could not be written (read-only, or a new one in a directory that is, or under a path that is a file), or a path that resolves outside the project (a link out, a directory that links out, a link to nothing) or into `node_modules` or `.git` is refused, and then nothing is written. A file is written beside its target and renamed over it, with the mode it had, so a write that stops midway leaves the file as it was; where its directory takes no new file, it is written in place, and a write that fails there puts the old text back or names the file beside that holds the new one. One that changed, or appeared, since `init` read it is refused (`changed while init ran; run it again`). Each file is printed once it is written. Installing `@afora/codegen` or `@afora/mcp` runs nothing and writes nothing: no package of afora declares an install script, so this command is the one step that sets an agent up, and `--dry-run` shows what it would write before it writes.

```bash
bunx @afora/cli init                              # the client is told by its files
bunx @afora/cli init --agent codex --dry-run
bunx afora init --agent claude --app src/domain/application.ts#App
```

### afora models check

Checks the model ids that the `openRouterModel` services of a spec declare, fallbacks included, against the [list of models](https://openrouter.ai/docs/api_reference/models) of OpenRouter. It runs when you ask for it, never on start.

```bash
bunx afora models check                # afora.json of this directory
bunx afora models check desk.json
```

It reads the spec and what it extends, then makes one request, `GET https://openrouter.ai/api/v1/models`, which needs no key: none is read or sent, and nothing of the spec leaves your machine. A spec with no `openRouterModel` service makes no request.

It reports an id that is not listed (a routing suffix such as `:nitro` or `:floor` is set aside; `:free` is an entry of its own), and, when the spec uses them, an id that does not list `tools` or `structured_outputs`. A step that calls `<service>.generate` or `.stream` with `tools` or `output` asks it of the alias it names; the formula `message` with `tools` asks them of its alias of the service `model`; a `modelTools` stage of an output does not name a model, so with one every alias is asked for tools. What only code uses, such as an `output` blueprint of a use case written by hand, is not seen.

It exits `0` when there is no problem, and `1` on one, or when the spec or the list cannot be read. A model declared in code, and not in the spec, is not checked.

### afora new package

Writes a package for afora: a repository provider, an HTTP sink, a service, a property or a formula. The package builds with `tsc`, passes the contract test of its kind with `bun test`, and, for the kinds a spec names, is found by `afora check` once a project installs it, all before you write any logic. It is a starting point that follows the rules of [Writing a package](writing-a-package.md).

```bash
bunx afora new package afora-provider-audit --kind provider
bunx afora new package @acme/afora-koa --kind sink --dir packages/koa --license
```

| Flag        | What it does                                                                           |
| ----------- | -------------------------------------------------------------------------------------- |
| `<name>`    | the npm name of the package, `afora-<kind>-<name>` or `@<scope>/afora-<name>`          |
| `--kind`    | `provider`, `sink`, `service`, `property` or `formula`; without it, a terminal asks with a select |
| `--dir`     | where to write it, under the current directory; the last part of the name by default   |
| `--license` | adds `LICENSE` (MIT) and `"license": "MIT"`                                            |

**What it writes.** For every kind: `package.json`, `tsconfig.json`, `src/index.ts`, `tests/contract.test.ts`, `README.md` (the install line and a usage block) and `.gitignore`, plus `LICENSE` with `--license`. The `package.json` is ESM, with `exports` and their types, `files`, `@afora/core` and `typebox` as `peerDependencies` (the range of [Packages built on afora](../VERSIONING.md#packages-built-on-afora): `>=27.1.0-beta.3 <28` from a prerelease of `afora`, `^27.1.0` from a release) and as `devDependencies` at the version of `afora`, the keywords `afora` and `afora-<kind>` (`afora-plugin` for a property), the scripts `build` and `typecheck` (`tsc`) and `test` (`bun test`), and the `"afora"` field codegen reads ([Catalogs](#catalogs)). The name in the code is the npm name without its scope, `afora-` and the kind, in camel case: `afora-provider-audit-log` gives the catalog name `auditLog` and the export `auditLogProvider`.

| Kind       | `src/index.ts`                                                                                                              | The test                          | `"afora"` field                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------- |
| `provider` | a factory made with `providerOf` over a `Map`, with the query rules `selectRows` and `rowMatcherOf`, and its `capabilities` | `providerContract`                | `providers: [{ name, export: "<name>Provider" }]`        |
| `sink`     | a sink made with `sinkOf` that serves HTTP through `compileRoutes`, with a standard `fetch(request)`                        | `httpProviderContract`            | `stages: [{ name, export: "<name>Sink", kind: "sink" }]` |
| `service`  | an interface, an implementation in memory, the declaration `serviceOf`, and a builder made with `serviceFactoryOf`          | `serviceContract`, with two cases | `services: [{ name, export: "<name>Service" }]`          |
| `property` | a property made with `propertyOf`, and a `blueprintPluginOf` that adds it to `ctx`                                          | `propertyContract`                | none: a property is code the application imports         |
| `formula`  | a catalog made with `formulaCatalogOf`: a formula with a record plugin and a use case plugin of its own, and `scripts/catalog.ts`, which writes the field | `formulaContract` | `formulas: [...]`, each formula whole, as data |

`src/` follows the rule of the core: no `node:` import, `Buffer` or Bun API, so the package loads on Node, Bun and Workers; its `tsconfig.json` gives it no Node or Bun types.

**What it refuses**, with exit `1` and nothing written: a name npm does not take for a new package (uppercase, spaces, a name built into Node), a name that gives no valid identifier for the code (`afora-provider-2fa`), takes one afora has built in (`inMemory`, `select`, `openapi`) or would give code that does not compile (`afora-plugin-type` would declare a second `Type`; `afora-plugin-optional` a key every blueprint context has), a `--dir` outside the current directory (also through a symbolic link), and a target that exists and is not empty, or is a file or a symbolic link. No file is overwritten, and there is no `--force`. The files are written into a new directory beside the target and then renamed to it, as `create-afora` does; a write that fails removes that directory and the parents it made for `--dir`. A `--kind` that is not one of the four, or none outside a terminal, exits `2`.

It never runs an install, `git` or anything on the network: it prints the commands to run next (`cd`, `bun install`, `bun test`, `bun run build`). With `--json`, one document with the `kind`, the `dir`, the `files` and the `next` commands. The command and its flags are stable; the content of the templates follows the docs and may change in any minor release. `bun run test:new-package` writes each kind, installs the packed `@afora/core`, runs its test, `tsc` and a scan of `src/`, and runs `afora check` on a spec that names it; CI runs it in the packages job.

### afora mcp

An [MCP](https://modelcontextprotocol.io) server on standard input and output, run by `main(argv)` of `@afora/mcp/cli`. It needs `@afora/mcp` installed in the project (`bun add -d @afora/mcp`); without it, `afora mcp` exits `1` and prints the command that installs it. An MCP client starts it and speaks to it; nothing but the protocol is written to standard output.

| Flag            | Meaning                                                                                                                                                                    | Default               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `--project`     | The project directory. Every write stays inside it.                                                                                                                        | The current directory |
| `--app`         | An application (`src/app.ts#App`) to extract the spec from when the project has no `afora.json`. Importing it needs Bun on the `PATH`.                                     | None                  |
| `--providers`   | A module, as a path from the project, exporting `providers` (or a default export): `{ name, module, export }[]`, the providers `provider.use` may name besides `inMemory`. | None                  |
| `--stages`      | The same for the stages of an output's `pipe`: `{ name, module, export, kind? }[]`; `select` and `openapi` are built in.                                                   | None                  |
| `--policies`    | The same for the event policies of a command: `{ name, module, export }[]`; `publishEvents` and `outboxEvents` are built in.                                                                   | None                  |
| `--services`    | The same for the service builders of the top-level `services`: `{ name, module, export, description?, options?, methods? }[]`; none is built in. `methods` gives how many arguments each method takes (`{ "send": 1, "put": [2, 3] }`), which the `service` steps are checked against. `afora_catalog` lists them.         | None                  |
| `--formulas`    | The same for the formulas of packages an entity may list: what `formulaEntriesOf` gives, each with its `module`; the standard ones are built in. | None                  |
| `--no-discover` | Reads the catalogs only from the flags.                                                                                                                                    | Found and flags       |
| `--embedder`    | Experimental. The module `afora rag index --embedder` takes: `afora_search` then ranks by meaning too ([search by meaning](../packages/mcp/README.md#search-by-meaning)). | By words only |
| `--vector-store` | The same for the vector store of the index of the project; needs `--embedder`. | The index file |
| `--probe`       | Adds the tool `afora_probe`, which runs the application of `afora.json` in memory. Needs Bun on the `PATH`.                                                                | Off                   |
| `-h`, `--help`  | Prints the usage and exits `0`.                                                                                                                                            |                       |

The catalog paths are resolved from `--project` here, not from the current directory as for the other commands. The catalogs found in the packages of the project ([Catalogs](#catalogs)) are read again on each tool call, so a package installed while the server runs is listed by the next `afora_catalog`, each entry with its `package`, without a restart.

**Exit codes.** `0` after the usage; `2` for an unknown flag or a flag without its value; `1` when it cannot start (for example a catalog module that does not export an array).

**Adding it to an agent.**

```bash
claude mcp add afora -- bunx @afora/mcp --project .
```

Any MCP client that starts a stdio server takes the same command and arguments; `bunx afora mcp --project .` starts the same server from a project that has `@afora/cli` and `@afora/mcp`.

### Tools

| Tool                  | What it does                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `afora_catalog`       | What a spec can use (the names; one entry and its cards with `about`; the entries by `section` and `name`, or all with `section: "all"`): Std properties, record plugins, reserved keys, repository action rules, exception layers, core exceptions, and the catalogs found in the packages (with `package`) and given by the flags. |
| `afora_schema`        | The shape of `afora.json`, or with `kind` of one kind of declaration, a line per key; the JSON Schema with `full: true`.                                                                                                       |
| `afora_project`       | The project as a map, read-only: entities, repositories, operations with their route and access, outputs. Reads an `--app` directly, else `afora.json`; lists drift when both exist.                                           |
| `afora_spec_read`     | Reads `afora.json` with its issues; with no file and an `--app`, the spec extracted from that code (not written). With `about`, one declaration and what it refers to. |
| `afora_extract`       | Extracts the spec of an application of the project, in a Bun subprocess. Writes nothing.                                                                                                                                       |
| `afora_spec_validate` | Validates a draft spec, or the file on disk; gives `{ valid, issues }`.                                                                                                                                                        |
| `afora_from_contract` | Compiles the HTTP contract of a brief (its Markdown table, or a line per route) into a draft of the spec, with what it assumed and what it has to ask. Writes nothing. |
| `afora_spec_upsert`   | Adds or replaces one declaration, validates the whole spec and writes only if it is valid; `generate: true` also generates and gives a `receipt`. With `draft`, writes a draft of `afora_from_contract`. With `ops`, a JSON Patch or a merge patch; one that drops a guarantee needs `accept`. |
| `afora_spec_remove`   | Removes one declaration; writes only if the spec stays valid.                                                                                                                                                                  |
| `afora_spec_write`    | Replaces the whole spec, validated first; `generate: true` as above.                                                                                                                                                           |
| `afora_generate`      | `dryRun: true` returns the files; otherwise writes them, then runs `tsc --noEmit -p <project>` of the project's `node_modules/typescript` when there is a `tsconfig.json`, and returns the diagnostics of the generated files. |
| `afora_diagram`       | A diagram of the project as Mermaid or PlantUML text (`view`: `entities`, `operations` or `events`), from `afora.json` or the application; an invalid `afora.json` gives its issues. Writes nothing.                           |
| `afora_docs`          | The documentation of the installed version: with `need`, a rule and an `afora.json` fragment for one thing to do; a page or a section by `name`; the three pages that match a `search` best; or the list of pages. Only the pages packaged with the server can be read. |
| `afora_probe`         | Only with `--probe`: runs the application of `afora.json` in memory, calls each HTTP operation and returns what does not hold. |

Three resources are available as well: `afora://spec/schema` (the JSON Schema of `afora.json`), `afora://catalog` and `afora://spec/guide` (a short guide for the agent), and two prompts, `afora:new` and `afora:change`. The [mcp README](../packages/mcp/README.md) has the details of each tool and of what the server runs.

### afora --version

Prints the versions of `@afora/cli`, `@afora/codegen` and `@afora/mcp` (`not installed` when it is not), and of the `@afora/core` the project resolves from the current directory. When that `@afora/core` is outside the peer range of `@afora/cli`, or is not found, it prints a warning to standard error. It exits `0`.

```bash
bunx afora --version
```

## Start a project: create-afora

`create-afora` makes a new project from a template: `bun create afora` and `npm create afora` run it. It is a package of its own, not a command of `afora`: it is run once, before a project has any dependency. It uses the interface of `afora` (`@afora/cli/ui`), so in a terminal it shows the banner, a select of the templates with the arrows, the copy as a step and a box of next steps; outside one it prints plain text.

```bash
bun create afora my-app
bun create afora my-app --template drizzle --install
npm create afora@latest my-app -- --template dynamodb   # npm passes flags after --
```

With `bun create`, give the long flags (`--template`, `--yes`, `--version`): bun does not pass `-t`, `-y` and `-v` on to `create-afora`.

```text
create-afora <name> [--template memory|drizzle|dynamodb] [--database sqlite|mysql] [--yes] [--install] [--plain] [--lang en|pt] [--no-motion]
```

| Flag                               | What it does                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `<name>`                           | the directory made in the current one, and the `name` of its `package.json`                          |
| `-t`, `--template`                 | `memory`, `drizzle` or `dynamodb`; without it, a terminal asks with a select                         |
| `--database`                       | only with `drizzle`: `sqlite` (the default) or `mysql`; without it, a terminal asks with a select    |
| `-y`, `--yes`                      | `memory` when `--template` is not given, `sqlite` for `drizzle`, without asking: for scripts and agents |
| `--install`                        | runs `install` of the package manager that ran `create-afora` in the new directory, and nothing else |
| `--plain`, `--lang`, `--no-motion` | as for `afora` ([In a terminal](#in-a-terminal)); plain output is English                            |
| `-h`, `--help`, `-v`, `--version`  | the usage, or the version of `create-afora`                                                          |

**Exit codes.** `0` when the project is written. `1` when it is refused or fails: then nothing is written, unless the install failed after the copy (the project stays, and the output of the install is printed). `2` for a command used wrongly, with the usage on standard error: no name or two names, an unknown flag or template (with the template it likely meant), a `--lang` that is not `en` or `pt`, and no `--template` nor `--yes` when there is no terminal to ask in (standard input or output is not one, or `CI`, `NO_COLOR`, `TERM=dumb`, `--plain`), so a script never waits for an answer.

**What it refuses**, with exit `1` and no file written:

- a name that is not what npm takes for a new unscoped package (1 to 214 characters, lowercase letters, digits, `-`, `.` and `_`, starting with a letter or a digit, not a module built into Node such as `http`; the same list on Bun and Node, so `ws` or `bun` are taken), so one with a path separator, a scope, `.` or `..` is refused too;
- a target that is not empty (the message lists what is there, the first ten names), a file at the target, and a symbolic link at the target, to a directory or to nothing;
- `--install` when `npm_config_user_agent` names none of `bun`, `npm`, `pnpm` and `yarn`: it runs only the package manager that ran it, read from the first word of that variable, and never one it guesses.

It never writes into the target and never follows a symbolic link: it copies the template into a new directory beside the target (`mkdtemp`, `.<name>-create-afora-XXXXXX`), each directory made without `recursive` and each file written with the `wx` flag, then renames that directory to the target. A rename replaces only an empty directory and does not follow a link, so a target that became a link, a file or a directory with something in it after the check gets nothing, and the command exits `1`. A copy that fails partway removes its directory: nothing is left behind. It makes no network call and runs no script of the template; `--install` is the one command it runs, without a shell (except on Windows, where `npm` is `npm.cmd`), with the arguments `install`.

**The templates.** Each is a small, complete project with the domain of the [quick start](../README.md#quick-start), a `User` and a `Register` use case served on Hono, so the three can be compared. Each has an `afora.json` whose `$schema` is `./node_modules/@afora/codegen/afora.schema.json`, the code `afora generate` gives for it (committed, under `src/domain/`), a `package.json` (with `@afora/cli` and `@afora/codegen`, which holds the `$schema` and must be a direct dependency for pnpm to put it in `node_modules`) with the scripts `check` (`afora check && afora generate --check`), `generate` (`afora generate`), `typecheck`, `test` and `start`, a `tsconfig.json`, one test, a short README and a `.gitignore`. The scripts pass no catalog flag: the catalogs come from the `"afora"` fields of the packages ([Catalogs](#catalogs)). The `@afora/*` versions are those of the release that published `create-afora` (the exact version for a prerelease), never `latest` resolved when it runs. The projects run on Bun (`bun test`, `Bun.serve`, `bun:sqlite`); the code of `memory` and `dynamodb` also builds for Node.

| Template   | Stores in                                                                                                                                                                           | Files besides the common ones                                                                                                                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`   | memory (`inMemory`)                                                                                                                                                                 | None                                                                                                                                                                                                                                                           |
| `drizzle`  | SQLite through `@afora/drizzle`, as the provider `sqlite` of the project's own `"afora"` field (`drizzleTableOf`, `dialect: "sqlite"`), so `generate` writes `src/domain/schema.ts` | `src/db.ts` (`bun:sqlite`, applies the migrations), `drizzle.config.ts`, `drizzle/` (the migration of drizzle-kit, committed), `pnpm-workspace.yaml` (lets pnpm 10 and 11 run the install script of esbuild, which drizzle-kit uses), the script `db:generate` |
| `dynamodb` | one table through `@afora/dynamodb`, DynamoDB Local in development; its command has no transaction, which DynamoDB cannot run                                                       | `src/dynamodb.ts` (the table and the client), `scripts/create-table.ts` (the table and its five GSIs), the script `db:create`                                                                                                                                  |

**`drizzle` with MySQL.** `--database mysql` copies the files of the template with MySQL over those of `drizzle`: the provider `mysql` (`drizzleTableOf`, `dialect: "mysql"`), `src/db.ts` over a `mysql2` pool of `DATABASE_URL`, which migrates only when `db:migrate` or the tests ask, the migration of `drizzle/` and a `Dockerfile` with no volume. It takes MySQL 8.0.21 or MariaDB 11.4.5 at least, and its test needs a server: CI runs it on both. The support is experimental.

The common files: `.gitignore`, `.yarnrc.yml` (`nodeLinker: node-modules`, so Yarn 2 and later make the `node_modules` that `afora` and Bun read), `README.md`, `afora.json`, `package.json`, `tsconfig.json`, `src/hash-password.ts`, `src/server.ts`, `src/domain/*.ts` (`application`, `commands`, `entities`, `exceptions`, `index`, `outputs`, `repositories`, `use-cases`) and `tests/accounts.test.ts`. The flags, the exit codes and these file lists are the contract of `create-afora`; the text it prints is not. Its test makes each template in a temporary directory from the packages of the repository, runs `check` and `generate` (the generated files must equal the committed ones), the type check and the tests of the template, and runs the application of `memory` and `dynamodb` built for Node 22.

## Aliases: afora-codegen and afora-mcp

`@afora/codegen` keeps its `afora-codegen` binary and `@afora/mcp` its `afora-mcp`, with the same arguments, the same output and the same exit codes: `afora-codegen <command>` is `afora <command>` for every command but `mcp`, and `afora-mcp` is `afora mcp`. One difference: `afora-codegen init` writes the files and installs nothing. Their usage names the `afora` equivalent, and the hints of a command (`run afora generate`, `write it with afora schema lock`) name the command that was typed. Nothing is deprecated.

`@afora/cli` installs `@afora/codegen` as its own dependency, so with an isolated linker (Bun, pnpm) a project that lists only `@afora/cli` has no `afora-codegen` or `afora-mcp` on its path. To call them directly, add `@afora/codegen` (and `@afora/mcp`) as direct dependencies of the project.

The difference is in the parsing of a command used wrongly. `afora` refuses an unknown flag with exit `2`, where `afora-codegen` takes it for an argument, and `afora-codegen` prints its usage, not the usage of the command, to standard error even for `--help`.

Each package exports its command line as `main(argv)`, which gives the exit code and is what `afora` calls: `import { main } from "@afora/codegen/cli"` (`main(["check", "afora.json"])`) and `import { main } from "@afora/mcp/cli"` (`main(["--project", "."])`, which starts the server on stdio). Importing them runs nothing.

`main` of `@afora/codegen/cli` takes a `reporter` too: every command reports what happens as events (`loaded`, `issues`, `valid`, `file` with its status, and each other `line`) instead of printing them. The default, `printReporter`, prints the lines `linesOf(event)` gives, which are the output of `afora-codegen`; `afora` passes its own to draw the screens of a terminal and the document of `--json`.

```bash
bunx afora-codegen check            # the same as: bunx afora check
bunx afora-mcp --project .          # the same as: bunx afora mcp --project .
```
