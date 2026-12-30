# Changelog

## Unreleased

- The `docker run` commands of the templates, and those `create-afora` prints, publish their ports on 127.0.0.1 (#893).
- The template `drizzle` takes `--database mysql`, and a terminal asks for it: the project on MySQL or MariaDB, experimental (#681).

## 27.2.0-beta.7 — 2026-12-28

A candidate of 27.2.0, with no changes since 27.2.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.6 — 2026-12-27

A candidate of 27.2.0, with no changes since 27.2.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.5 — 2026-12-25

- Each template has a `Dockerfile` and a `.dockerignore`, `memory` and `dynamodb` a `Dockerfile.node`, with images that run as a user that is not root; `GET /health` and `GET /ready`; and ends on SIGTERM after the open requests. `drizzle` has `db:migrate` (#680).

## 27.2.0-beta.4 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.3 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

A candidate of 27.2.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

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

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

### Added

- First release (#320): `create-afora`, which `bun create afora` and `npm create afora` run. It copies one of three templates, `memory`, `drizzle` (SQLite through `@afora/drizzle`, with drizzle-kit migrations) and `dynamodb` (one table through `@afora/dynamodb`), each a small project with the domain of the quick start: an `afora.json`, its generated code committed, a server on Hono, one test, a `tsconfig.json`, a README, a `.gitignore` and a `.yarnrc.yml` (`nodeLinker: node-modules`; drizzle also a `pnpm-workspace.yaml` for esbuild), with the scripts `check`, `generate`, `typecheck`, `test` and `start` and the `@afora/*` versions of its release. Flags `--template`, `--yes`, `--install`, `--plain`, `--lang` and `--no-motion`; the interface of `@afora/cli/ui` in a terminal, plain text outside one. It refuses an invalid name, a target that is not empty and a symbolic link with exit `1` and nothing written, exits `2` without a terminal and without `--template` or `--yes`, and `--install` runs only the package manager that ran it. The template is copied beside the target and renamed to it, so nothing is written through a link and a failed copy leaves nothing behind. With `bun create`, use the long flags. See [docs/cli.md](../../docs/cli.md#start-a-project-create-afora) and the [root CHANGELOG](../../CHANGELOG.md).
