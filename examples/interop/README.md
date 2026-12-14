# Interop

This directory runs the code of the documentation against the real libraries it names. It is a test suite for the docs, with its own `package.json` (Hono, tRPC, oRPC, NestJS, TanStack Form, vitest, jest, Zod and others at pinned versions). It is not a template. To start a project, use [`bun create afora`](../../packages/create-afora/README.md) or copy [`blog`](../blog/README.md).

From the root of the repository: `bun run test:interop`. It installs here, type-checks `guides/`, runs `bun test`, then runs `*.vitest.ts` and `*.jest.ts` on Node.

| Files                                                                       | Back                                                                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `quickstart.ts`, `quickstart.afora.json`, `quickstart.test.ts`              | the [quick start](../../README.md#quick-start) of the README, in TypeScript and in `afora.json` (they must be equal) |
| `from-json/`                                                                | the `afora.json` project of the README, generated and served                                                         |
| `tutorial.ts`, `crud.ts`, and their tests                                   | the [tutorial](../../docs/tutorial.md) and the four declarations of [docs/README.md](../../docs/README.md)           |
| `recipes/*.ts`, `recipes.test.ts`                                           | one page of [recipes](../../docs/recipes/) each, which must contain the code of its file                             |
| `guides/nestjs*.ts`, `accounts.ts`, `decorators.ts`, `nestjs.test.ts`       | [coming from NestJS](../../docs/coming-from-nestjs.md)                                                               |
| `guides/trpc*.ts`, `orpc*.ts`, `todo*.ts`, `afora-client.ts`, `rpc.test.ts` | [coming from tRPC and oRPC](../../docs/coming-from-rpc.md)                                                           |
| `writing-a-package/`                                                        | the worked package of [writing a package](../../docs/writing-a-package.md)                                           |
| `migration.ts`, `migration.test.ts`                                         | a worked move of an existing API to afora (settings, UUID ids, SQLite, uploads); no page contains it                 |
| `interop.test.ts`, `schemas.ts`                                             | Hono, tRPC and TanStack Form taking an afora schema as a Standard Schema                                             |
| `spy-vitest.vitest.ts`, `spy-jest.jest.ts`                                  | what `vi.spyOn` and `jest.spyOn` give on a repository ([testing](../../docs/testing.md)), on vitest and on jest      |

A page and its file should say the same thing. When you change a page of the docs, change its file here, and the other way round.
