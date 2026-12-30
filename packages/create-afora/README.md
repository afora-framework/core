# create-afora

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Starts an [afora](../../README.md) project: `bun create afora` and `npm create afora` run this package, which copies a template into a new directory. Each template is a small, complete project with the domain of the [quick start](../../README.md#quick-start), a `User` registered through a use case and served on Hono, already generated and tested.

```bash
bun create afora my-app
npm create afora@latest my-app   # npm passes flags after --: npm create afora@latest my-app -- --template drizzle
```

With `bun create`, give the long flags (`--template`, `--yes`, `--version`): bun does not pass `-t`, `-y` and `-v` on.

In a terminal it asks for the template with a select; `--template` chooses it and `--yes` takes `memory`, without asking. Without a terminal (a script, CI, an agent) one of the two is required: it exits `2` instead of waiting.

## The templates

| Template   | Stores in                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------- |
| `memory`   | memory: nothing else runs                                                                   |
| `drizzle`  | SQLite through [`@afora/drizzle`](../drizzle/README.md), with the migrations of drizzle-kit; MySQL or MariaDB with `--database mysql` |
| `dynamodb` | one table through [`@afora/dynamodb`](../dynamodb/README.md), DynamoDB Local in development |

Each holds an `afora.json` (with its `$schema`, for an editor), the code `afora generate` gives for it under `src/domain/`, a server, one test, a `tsconfig.json`, a short README, a `.gitignore` and a `.yarnrc.yml` (Yarn 2 and later with a `node_modules`), and a `package.json` whose scripts are `check` (`afora check && afora generate --check`), `generate`, `typecheck`, `test` and `start`. The `@afora/*` versions are those of the release of this package. The projects run on Bun.

## Flags

| Flag                               | What it does                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `<name>`                           | the new directory, in the current one, and the `name` of its `package.json`                               |
| `-t`, `--template`                 | `memory`, `drizzle` or `dynamodb`                                                                         |
| `--database`                       | of `drizzle`: `sqlite` (default) or `mysql` (experimental; MariaDB too); a terminal asks                 |
| `-y`, `--yes`                      | `memory` when `--template` is not given, and `sqlite` for `drizzle`, without asking                       |
| `--install`                        | runs `install` of the package manager that ran `create-afora` (`npm_config_user_agent`), and nothing else |
| `--plain`, `--lang`, `--no-motion` | as for [`afora`](../../docs/cli.md#in-a-terminal)                                                         |
| `-h`, `--help`, `-v`, `--version`  | the usage, or the version                                                                                 |

It refuses, with exit `1` and nothing written: a name that is not a valid new package name (a path separator included), a target that is not empty, a file or a symbolic link at the target, and `--install` when it cannot tell which package manager ran it. It never overwrites a file, never follows a symbolic link out of the target, runs no script of the template and makes no network call itself. The reference, with the file list of each template, is in [docs/cli.md](../../docs/cli.md#start-a-project-create-afora).

## Development

The generated code of each template is committed. After a change of a spec or of `@afora/codegen`, build the packages and write it again:

```bash
bun run build:packages                         # at the root
cd packages/create-afora && bun run regenerate
```

`bun run test:create-afora` (at the root, after `build:packages`) makes each template from the packed builds of the repository, runs `check` and `generate` (the generated files must equal the committed ones), the type check and the tests of the template on Bun (those of `dynamodb` when `DYNAMODB_ENDPOINT` names a DynamoDB Local), and the application of `memory` and `dynamodb` built for Node.
