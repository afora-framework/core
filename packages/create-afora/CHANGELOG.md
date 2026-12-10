# Changelog

## Unreleased

### Added

- First release (#320): `create-afora`, which `bun create afora` and `npm create afora` run. It copies one of three templates, `memory`, `drizzle` (SQLite through `@afora/drizzle`, with drizzle-kit migrations) and `dynamodb` (one table through `@afora/dynamodb`), each a small project with the domain of the quick start: an `afora.json`, its generated code committed, a server on Hono, one test, a `tsconfig.json`, a README and a `.gitignore`, with the scripts `check`, `generate`, `typecheck`, `test` and `start` and the `@afora/*` versions of its release. Flags `--template`, `--yes`, `--install`, `--plain`, `--lang` and `--no-motion`; the interface of `@afora/cli/ui` in a terminal, plain text outside one. It refuses an invalid name, a target that is not empty and a symbolic link with exit `1` and nothing written, exits `2` without a terminal and without `--template` or `--yes`, and `--install` runs only the package manager that ran it. See [docs/cli.md](../../docs/cli.md#start-a-project-create-afora) and the [root CHANGELOG](../../CHANGELOG.md).
