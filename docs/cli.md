# Command line

Two packages install a command: `@afora/codegen` gives `afora-codegen`, and `@afora/mcp` gives `afora-mcp`. Both are published as ESM with a `node` shebang and run on Node >= 22 or Bun >= 1.4.4. Each has peer dependencies on `@afora/core` and TypeBox, so install them in the project:

```bash
bun add @afora/core typebox
bun add -d @afora/codegen           # afora-codegen
bun add -d @afora/mcp               # afora-mcp
bunx afora-codegen --help           # or: npx afora-codegen --help
```

This page is the reference of what each command takes, prints and returns. For the format of the spec, see [afora.json](afora-json.md), and for each issue code, the [troubleshooting](troubleshooting.md#afora-codegen-and-afora-mcp) table.

**Exit codes of `afora-codegen`.** `0` for success, `1` for a failure (an invalid spec, a refused file, a lock that is stale, a file that cannot be loaded), `2` for a command used wrongly (an unknown command, `extract` without `#Export`, `schema` without `lock` or `check`, `diagram` with an unknown `--view` or `--format`, `client` without `--from`, with a `--max-bytes` or `--timeout` that is not a whole number or a URL that is not `http(s)`, `init` without a known `--agent`, with an `--app` that is not `<path>#Export` (letters, digits and `_ . / @ -` in the path), or with an argument it does not take). With no command, or `--help` or `-h`, it prints the usage and exits `0`. The usage always goes to standard error.

## afora-codegen

```text
afora-codegen check [afora.json] [--providers module] [--stages module] [--policies module] [--services module]
afora-codegen generate [afora.json] [--out dir] [--check] [--providers module] [--stages module] [--policies module] [--services module]
afora-codegen extract <file.ts>#App [--output-dir dir] [--import key=./file.ts#name]...
afora-codegen schema lock <file.ts>#App [--out afora.lock.json] [--force]
afora-codegen schema check <file.ts>#App [--lock afora.lock.json]
afora-codegen validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped]
afora-codegen client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module]
afora-codegen diagram [afora.json | <file.ts>#App] [--view entities|operations|events] [--format mermaid|plantuml] [--out file]
afora-codegen init --agent claude|agents|cursor [--app <file.ts>#App] [--dry-run] [--force]
```

Problems print one per line to standard error as `path: [code] message`, then `N problems.` (the path is `(root)` for the spec itself).

### Catalog flags

`--providers`, `--stages`, `--policies` and `--services` give codegen the names a spec may use beyond the built-in ones. Each takes the path of a module (relative to the current directory) that exports `providers`, `stages`, `policies` or `services`, or a default export, as an array:

| Flag          | Exports                                                          | Built in            |
| ------------- | ---------------------------------------------------------------- | ------------------- |
| `--providers` | `providers`: `{ name, module, export, tables? }[]`               | `inMemory`          |
| `--stages`    | `stages`: `{ name, module, export, kind? }[]`                    | `select`, `openapi` |
| `--policies`  | `policies`: `{ name, module, export }[]`                         | `publishEvents`     |
| `--services`  | `services`: `{ name, module, export, description?, options? }[]` | None                |

`module` is a package or a path relative to the output directory, and `export` is the factory (for a service, the builder that gives the factory). The `options` of a service entry is the JSON Schema its options are checked against. A provider with `tables` (`{ export, module?, dialect }`, as `drizzleCatalogOf` of `@afora/drizzle` gives) also has its tables generated from the entities stored through it, in `schema.ts` (one dialect) or `schema.<dialect>.ts` (several; `postgres` is `schema.pg.ts`). A module that does not export an array fails with `<path> must export <key> (or a default export): an array of { name, module, export }.` See [afora.json](afora-json.md#catalogs-providers-stages-event-policies-and-services).

### afora-codegen check

Validates the spec and writes nothing.

- **Argument.** The spec file; `afora.json` in the current directory when left out. A spec that `extends` others is resolved first.
- **Flags.** The four catalog flags.
- **Output.** `<absolute path> is valid.` and exit `0`; or the issues and exit `1`. A file that cannot be read or parsed prints `Cannot read <path>: ...` and exits `1`.

```bash
bunx afora-codegen check
bunx afora-codegen check specs/blog.afora.json --stages ./stages.ts
```

### afora-codegen generate

Validates the spec like `check`, then writes the TypeScript.

- **Argument.** The spec file, `afora.json` by default.
- **`--out dir`.** Where to write, replacing `output.dir` of the spec. Both are relative to the directory of the spec file.
- **Catalog flags.** As in `check`.
- **`--check`.** Writes nothing. Each file that `generate` would write or remove is printed as `stale <path>`, and the exit code is `1`; when there is none it prints `The generated files are up to date.` and exits `0`. It is the check that the committed code is what the spec gives, without git.
- **Output.** One line per file, `wrote <path>` or `removed <path>`, or `Everything is up to date.` when nothing changed. Exit `0`.
- **What it touches.** It overwrites and removes only files that start with the generated banner, so rerunning it is safe and a file you wrote by hand is never replaced. A file that exists without the banner, is not a regular file, is a symbolic link, or would resolve outside the project is refused: nothing is written, each is printed as `refused <path>: <reason>`, and the exit code is `1`.

```bash
bunx afora-codegen generate --stages ./stages.ts
bunx afora-codegen generate afora.json --out src/domain
```

### afora-codegen extract

Prints the `afora.json` of an application written in TypeScript.

- **Argument.** `<file.ts>#ExportName`: the file and the name of an exported application (an object with `describe()`). Without `#` it exits `2`; a file that does not export one prints `<path> does not export an application named <Name>.` and exits `1`.
- **`--output-dir dir`.** Sets `output.dir` in the printed spec.
- **`--import key=./file.ts#name`.** Repeatable. Maps something a spec cannot describe to the export it is imported from: a provider made without `providerOf` (`provider`, `repositories.<Name>.provider`, `providers.<key>`), a hand-written use case (`useCases.<Name>`), the `run` function of a steps use case (`useCases.<Name>.run.<name>`), a command handler (`commands.<Name>.events`, `commands.<Name>.onEventError`), a publisher (`publishers.<key>`), a service factory made without `serviceFactoryOf` (`services.<name>`), a stage written by hand (`outputs.<Name>.pipe.<index>`) or an upgrade step (`entities.<Name>.upgrade.<n>`). A value that is not `key=value` is an error.
- **Output.** The spec as JSON on standard output (tab indented), so redirect it: `> afora.json`.
- **Runtime.** It imports your file: run it with Bun, or Node >= 22.18 (type stripping on by default) for TypeScript files.

```bash
bunx afora-codegen extract src/app.ts#App > afora.json
bunx afora-codegen extract src/app.ts#App --import provider=./db.ts#provider > afora.json
```

### afora-codegen validators

Writes validators for a client: one module per property, blueprint, record and entity, and per inline input and response of a use case, which parse as `@afora/core` does without loading it or TypeBox. See [Validators for a client](client-validators.md).

- **Argument.** The spec file (`afora.json` by default), or `<file.ts>#ExportName` for an application written in TypeScript, whose spec is read as `extract` reads it.
- **`--out dir`.** Where to write. `<output.dir>/validators` of the spec by default. Relative to the directory of the spec file, or to the current directory for an application.
- **`--allow-skipped`.** Exits `0` even when a declaration has no validator.
- **Catalog flags.** As in `check`.
- **Output.** As `generate`: `wrote <path>` per file, or `Everything is up to date.`, and `refused <path>: <reason>` with exit `1` for a file without the banner. Then each declaration it could not write, `skipped <path>: [code] message` (an opaque property, a field that holds a record, a schema the runtime does not check...), then `N declarations have no validator.` (`1 declaration has` for one) and exit `1`, or `0` with `--allow-skipped`. An invalid spec is reported as in `check`, nothing written, exit `1`.

```bash
bunx afora-codegen validators --out web/src/validators
bunx afora-codegen validators src/app.ts#App --out web/src/validators --allow-skipped
```

### afora-codegen client

Writes a typed client of the use cases of a spec, or of the contracts a running server serves (the [`contracts` option](outputs.md#serving-the-contracts) of the HTTP sinks): `contracts.ts`, with one `contractOf` per use case and the blueprints, records, entities and exceptions it names, and `client.ts`, whose `client({ transport })` is [`clientOf`](use-cases.md#calling-a-contract) of them all. Both import only `@afora/core/client`.

- **`--from`.** An `http://` or `https://` URL, or a spec file. A URL is fetched with `accept: application/json` and read as data: nothing is loaded or run from it, and a document read from a URL cannot `extends` another spec. A redirect is followed only to another `http` or `https` URL. A file is read as `check` reads it, with what it extends.
- **`--out dir`.** Where to write, relative to the current directory. `src/client` by default.
- **`--max-bytes n`.** The most bytes read from a URL, counted as they arrive, with or without a `content-length`. `1000000` (1 MB) by default.
- **`--timeout ms`.** The most milliseconds to wait for the answer of a URL and its whole body. `30000` by default.
- **Catalog flags.** `--providers`, `--stages`, `--policies` and `--services`, as for `generate` ([Catalog flags](#catalog-flags)): the spec is validated with them.
- **`--allow-skipped`.** Exits `0` even when a use case is not written.
- **What it writes.** Each use case with a `route`, with its `input`, `response`, `errors`, `description`, `tags` and `deprecated` (not its `access`, which the server enforces). A record or an entity is the blueprint of its JSON, as the server sends it: an entity with `id`, `createdAt`, `updatedAt` and `deletedAt` (and `version`, `expiresAt` when it has them), and a key the record declares sensitive as the mask (text, or any JSON for an object or a list). A `password` is text: the server checks and hashes it. An exception is `exceptionOf` with its name and layer, so a problem that names it is raised as it.
- **Output.** As `generate`: `wrote <path>` per file, or `Everything is up to date.`, and `refused <path>: <reason>` with exit `1` and nothing written. Then what it left out, `skipped <path>: [code] message`: a standard use case (`client_generic`), a use case without a route (`client_no_route`), a response that is a list of values other than objects (`client_list_response`), and the keys the `plugins` of a record add (`client_plugins`; the record is written without them, so the client rejects a response that holds them). Then `N declarations are not in the client.` (`1 declaration is` for one) and exit `1`, or `0` with `--allow-skipped`. The files are written either way: the exit code is what tells CI that something is missing.
- **Failures.** A URL that cannot be fetched, an answer that does not end within `--timeout`, that is not a 2xx, that is larger than `--max-bytes`, that is not JSON, that has `extends` (`invalid_extends`), or that is not a valid spec (its issues are printed as `check` prints them) exits `1` and writes nothing. A `--from` with a scheme other than `http` or `https` (`ftp://`, `file://`) exits `2`.

```bash
bunx afora-codegen client --from https://api.example.com/.afora/contracts --out web/src/api
bunx afora-codegen client --from afora.json
```

### afora-codegen schema

Writes and checks the [schema lock](schema-evolution.md#the-lock), `afora.lock.json`, which records the shape of each entity of an application.

```bash
bunx afora-codegen schema lock src/app.ts#App            # write afora.lock.json; commit it
bunx afora-codegen schema check src/app.ts#App           # in CI
```

**`schema lock <file.ts>#App`**

- **`--out file`.** The lock to write. `afora.lock.json` in the current directory by default.
- **`--force`.** Writes even when a change needs a declaration the code lacks.
- **Behavior.** It compares the application with the lock that is there. When a change needs a `fill`, `renamedFrom`, `previousNames` or `upgrade` step that the code does not declare (or an entity needs a higher `schemaVersion`), it prints each change, the stubs to add to the options of `entityOf`, and `Not written: declare what the changes need, or pass --force.`, and exits `1`. Otherwise it writes the file, prints `wrote <path>` and exits `0`.

**`schema check <file.ts>#App`**

- **`--lock file`.** The lock to compare with. `afora.lock.json` in the current directory by default.
- **Behavior.** Exits `0` and prints `<path> is up to date.` when the lock matches. It exits `1` when the lock does not exist (`<path> does not exist: write it with afora-codegen schema lock.`), when it is stale (each change is printed, then `<path> is stale: N changes; update it with afora-codegen schema lock.`), when a declared change is not satisfied, when an entity of the lock is gone without `previousNames`, or when a `schemaVersion` went down. For each missing step it prints a stub to paste into `entityOf`.

`app.start({ lock })` runs the same check in the process, and refuses to start with `SchemaLockMismatch`. See [Schema evolution](schema-evolution.md).

### afora-codegen diagram

Prints a diagram of the application as text, Mermaid or PlantUML, from the spec or from the code. It is `diagramOf` of the [package](../packages/codegen/README.md#api).

- **Argument.** The spec file, `afora.json` by default, or `<file.ts>#ExportName` to read an application through `extract` (it imports the file, as `extract` does). A spec and the application generated from it give the same diagram.
- **`--view`.** `entities` (the default): entities and records, their keys with unique ones marked `UK` and sensitive ones marked `sensitive`, never with a value or an example, and the relations between them. `operations`: outputs, commands, use cases with their declared route and access, and the repositories, use cases, environments, services and errors each one uses. `events`: entity events, the commands whose `events` (a policy, a handler or `manual`) takes them, and the publishers they reach; empty without events.
- **`--format`.** `mermaid` (the default) or `plantuml`.
- **`--out file`.** Writes the diagram to the file and prints `wrote <path>`; without it the diagram goes to standard output.
- **Catalog flags and `--import`.** As in `check` for a spec file, and as in `extract` for an application.
- **Output.** Deterministic: names sorted, no dates, so the file can be committed and compared in CI. The names of the nodes are not part of the contract; the views and the flags are. Exit `0`; `1` for an invalid spec (its issues are printed as `check` prints them) or a file that does not export the application; `2` for an unknown view or format.

```bash
bunx afora-codegen diagram --view operations > docs/operations.mmd
bunx afora-codegen diagram src/domain/application.ts#App --format plantuml --out entities.puml
```

### afora-codegen init

Sets up an agent for the project in the current directory: the MCP entry of its client, a short block of instructions, and an `afora:check` script.

- **`--agent`.** `claude`: `.mcp.json` and a block in `CLAUDE.md`. `cursor`: `.cursor/mcp.json` and the rule `.cursor/rules/afora.mdc`. `agents`: a block in `AGENTS.md`, for the clients that read it. Each MCP entry is `afora`, which runs `bunx @afora/mcp --project .`. The instructions say to change `afora.json` through the server (`afora_spec_upsert` or `afora_spec_write`, then `afora_spec_validate` and `afora_generate`), to never edit a generated file, to read `afora_docs`, and to run the `afora:check` script before finishing; their text is not part of the contract.
- **The `afora:check` script.** `afora-codegen check && afora-codegen generate --check` in `package.json` (created when there is none), with `&& afora-codegen schema check "<file.ts>#App"` when `--app` names the application. `generate --check` fails when a generated file differs from the spec, so the script catches an edited or stale generated file. A `check` script of the project is never read or changed.
- **Existing files.** The MCP entry is added to the JSON that is there, and the other servers are kept. The instructions sit between `<!-- afora:begin ... -->` and `<!-- afora:end -->`, so a second run replaces only that block and leaves the rest of the file as it is. The block belongs to `init`: what is written inside it is replaced on each run, with or without `--force`, so keep your own text outside the markers. Running it again changes nothing and prints `unchanged <path>`.
- **`--force`.** An `afora` entry or an `afora:check` script that someone changed is refused without it (`refused <path>: ... pass --force to replace it`, nothing written, exit `1`); with it, init replaces them and only them. A file that is not valid JSON, or a block with one marker and not the other, is refused even with `--force`.
- **`--dry-run`.** Writes nothing, and prints each file it would create or update, whole.
- **What it touches.** Only those files, inside the current directory. A file that is a symbolic link to another file of the project (`CLAUDE.md -> AGENTS.md`) is written through the link, to its target. A path that resolves outside the project (a link out, a directory that links out, a link to nothing) or into `node_modules` or `.git` is refused, and then nothing is written; each target is checked again right before the write. Installing `@afora/codegen` or `@afora/mcp` runs nothing and writes nothing: no package of afora declares an install script, so this command is the one step that sets an agent up, and `--dry-run` shows what it would write before it writes.

```bash
bunx afora-codegen init --agent claude --dry-run
bunx afora-codegen init --agent claude --app src/domain/application.ts#App
```

## afora-mcp

An [MCP](https://modelcontextprotocol.io) server on standard input and output. It does not take a subcommand: an MCP client starts it and speaks to it.

```text
afora-mcp [--project <dir>] [--app <file.ts#Export>] [--providers <module>] [--stages <module>] [--policies <module>] [--services <module>]
```

| Flag           | Meaning                                                                                                                                                                    | Default               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `--project`    | The project directory. Every write stays inside it.                                                                                                                        | The current directory |
| `--app`        | An application (`src/app.ts#App`) to extract the spec from when the project has no `afora.json`. Importing it needs Bun on the `PATH`.                                     | None                  |
| `--providers`  | A module, as a path from the project, exporting `providers` (or a default export): `{ name, module, export }[]`, the providers `provider.use` may name besides `inMemory`. | None                  |
| `--stages`     | The same for the stages of an output's `pipe`: `{ name, module, export, kind? }[]`; `select` and `openapi` are built in.                                                   | None                  |
| `--policies`   | The same for the event policies of a command: `{ name, module, export }[]`; `publishEvents` is built in.                                                                   | None                  |
| `--services`   | The same for the service builders of the top-level `services`: `{ name, module, export, description?, options? }[]`; none is built in. `afora_catalog` lists them.         | None                  |
| `-h`, `--help` | Prints the usage to standard error (standard output carries the protocol) and exits `0`.                                                                                   |                       |

The catalog paths are resolved from `--project` here, not from the current directory as in `afora-codegen`.

**Exit codes.** `0` after the usage; `2` for an unknown flag or a flag without its value; `1` when it cannot start (for example a catalog module that does not export an array).

**Adding it to an agent.**

```bash
claude mcp add afora -- bunx @afora/mcp --project .
```

Any MCP client that starts a stdio server takes the same command and arguments.

### Tools

| Tool                  | What it does                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `afora_catalog`       | What a spec can use: Std properties, record plugins, reserved keys, repository action rules, exception layers, core exceptions, and the catalogs given by the flags.                                                           |
| `afora_project`       | The project as a map, read-only: entities, repositories, operations with their route and access, outputs. Reads an `--app` directly, else `afora.json`; lists drift when both exist.                                           |
| `afora_spec_read`     | Reads `afora.json` with its issues; with no file and an `--app`, the spec extracted from that code (not written).                                                                                                              |
| `afora_extract`       | Extracts the spec of an application of the project, in a Bun subprocess. Writes nothing.                                                                                                                                       |
| `afora_spec_validate` | Validates a draft spec, or the file on disk; gives `{ valid, issues }`.                                                                                                                                                        |
| `afora_spec_upsert`   | Adds or replaces one declaration, validates the whole spec and writes only if it is valid.                                                                                                                                     |
| `afora_spec_remove`   | Removes one declaration; writes only if the spec stays valid.                                                                                                                                                                  |
| `afora_spec_write`    | Replaces the whole spec, validated first.                                                                                                                                                                                      |
| `afora_generate`      | `dryRun: true` returns the files; otherwise writes them, then runs `tsc --noEmit -p <project>` of the project's `node_modules/typescript` when there is a `tsconfig.json`, and returns the diagnostics of the generated files. |
| `afora_diagram`       | A diagram of the project as Mermaid or PlantUML text (`view`: `entities`, `operations` or `events`), from `afora.json` or the application; an invalid `afora.json` gives its issues. Writes nothing.                           |
| `afora_docs`          | The documentation of the installed version: the list of pages, a page by `name`, or the pages that contain a `search` term. Only the pages packaged with the server can be read.                                               |

Three resources are available as well: `afora://spec/schema` (the JSON Schema of `afora.json`), `afora://catalog` and `afora://spec/guide` (a short guide for the agent). The [mcp README](../packages/mcp/README.md) has the details of each tool and of what the server runs.
