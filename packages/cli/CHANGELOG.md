# Changelog

## 27.2.0-beta.7 — 2026-12-28

- `afora mcp` takes `--embedder` and `--vector-store`, experimental: `afora_search` of the server then ranks by meaning too (#399).
- `afora models check` says which model ids declared for `openRouterModel` do not exist, or lack tools or structured output the spec uses, from the public list of models, without a key (#491).

## 27.2.0-beta.6 — 2026-12-27

- `afora new package --kind formula` writes a package of formulas that passes `formulaContract`, experimental (#654).
- `afora add`, `explain` and `eject` work on the formulas of installed packages, and every command that validates a spec takes `--formulas` (#654).
- `afora upgrade-formula` and `afora remove`, and `--lock` in `check`, `generate`, `add` and `eject`, experimental (#689).
- `afora new package` refuses the name `messages` for a sink, which is built in (#489).
- `afora explain`, `add`, `upgrade-formula`, `remove` and `eject` tell the code an application has in the place of a part of a formula, or around it, experimental (#690).
- `afora add` and `afora explain` show the options of the use cases a formula gives, first those that give rights (#687).
- Every command prints the characters that show nothing or change the direction of a line as `\uXXXX`, `--json` included, where the value stays the same.

## 27.2.0-beta.5 — 2026-12-25

- `afora add` and `afora explain`, experimental (#687).
- `afora eject`, experimental (#688).
- `afora diff` (#273).
- `afora env` (#680).

## 27.2.0-beta.4 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.3 — 2026-12-22

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- `afora mcp --probe` adds the tool `afora_probe`, off by default: it runs the application of `afora.json` in memory and returns what does not hold (#468).
- `afora dev --run "<command>" --trace` prints each request the command handles as a tree, when the application has no `trace` of its own (#490).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- **`afora init` installs the packages of afora the project lacks.** A script that calls it now uses the network, may change `package.json` and the lockfile, and gets exit `1` when the install fails. `--no-install` keeps what it did before, and a later run completes an install that failed or was skipped. On Windows, the package manager is looked for on the `PATH` alone.
- `afora init` finds the client by the files of the project, and sets up Codex (`--agent codex`). `bunx @afora/cli init` runs it in a project that has no afora yet.
- `afora dev` prints the warnings and the notes of the spec when they change, as `warning` events with `--json` (#466).

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

A candidate of 27.1.0, with no changes since 27.1.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

### Added

- `afora dev [afora.json] [--out dir] [--run "<command>"]` (#328): watches the spec, what it extends and its catalogs, checks and generates on each change with `@afora/codegen`, and restarts the command of `--run` when a file changed. See the [root CHANGELOG](../../CHANGELOG.md).
- `afora new package <name> --kind provider|sink|service|property` (#324): writes a package for afora from the templates of this package (`templates/`), with its contract test passing and the `"afora"` field codegen reads. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

### Added

- First release (#319): `afora`, one command line for afora. `afora check`, `generate [--check]`, `extract`, `schema lock|check`, `validators`, `diagram`, `client` and `init` run `main(argv)` of `@afora/codegen/cli`, and `afora mcp` runs `main(argv)` of `@afora/mcp/cli`, with the same output and exit codes as `afora-codegen` and `afora-mcp`. The arguments are parsed once with `parseArgs` of `node:util`: an unknown command or flag exits `2` with the usage on standard error, `--help` exits `0`. `@afora/codegen` is a dependency at the same version and `@afora/mcp` an optional peer: without it, `afora mcp` exits `1` with the command that installs it. `afora --version` prints the versions of the three packages and of the `@afora/core` the project resolves, and warns when it is outside the peer range. See the [root CHANGELOG](../../CHANGELOG.md).
- An interface in a terminal (#319): the symbol of afora in braille rising from the horizon beside the word, the line and the version on `afora` and `--help`, with the commands in two columns; a live tree of the spec on `check` with "did you mean" for an unknown name; the files of `generate` under a layer-block progress bar with a summary box; an arrow-key select for the agent of `init`; `✗` and `➜ did you mean` for a command used wrongly. Modes `plain`, `color`, `rich` and `json`, chosen from the terminal, `CI`, `NO_COLOR`, `FORCE_COLOR=0`, `TERM=dumb`, `--plain` and `--json`; plain is the output of `afora-codegen`, byte for byte. Global flags `--plain`, `--json`, `--lang en|pt` and `--no-motion`; `AFORA_LANG`, `AFORA_NO_MOTION`, `AFORA_THEME`. English and Portuguese. Ink and React are dependencies, loaded only in rich mode. `@afora/cli/ui` exports the interface for `create-afora`.
- `afora generate` takes `--max-bytes` and `--timeout` for the documents of `remotes` (#315), and `afora check` reads their pin, never the network.
