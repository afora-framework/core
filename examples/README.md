# Examples

Each directory here has its own `package.json` and its own README. Run the commands from the root of the repository, after `bun install` there. Each command runs the tests of its example. Those tests keep it honest: when the code or the docs it backs drift, they fail.

| Example                                | What it shows                                                                                                                                                                                                                                                                                                                                          | For                                  | Run, from the root         | Kept honest by                                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`blog`](blog/README.md)               | A whole HTTP API generated from one [`afora.json`](../docs/afora-json.md): users with [`authenticatable`](../docs/auth.md), posts with an author, soft deletion, SQLite through [`@afora/drizzle`](../packages/drizzle/README.md), an [OpenAPI](../docs/openapi.md) document                                                                           | Copy                                 | `bun run test:blog`        | `blog.test.ts`: no drift in `src/domain`, the API, a valid OpenAPI document, `extractSpec` giving the spec back                                         |
| [`agent-built`](agent-built/README.md) | A ticketing backend an agent built through the [MCP server](../packages/mcp/README.md) alone, checked on six invariants next to a Hono and Zod baseline ([building with an agent](../docs/building-with-an-agent.md))                                                                                                                                  | Read                                 | `bun run test:agent-built` | `agent-built.test.ts` and `eval-workflow.test.ts`: the replay gives the app byte for byte, the invariants hold, `eval/RESULTS.md` is what the runs give |
| [`interop`](interop/README.md)         | The code of the [README](../README.md), the [tutorial](../docs/tutorial.md), the [recipes](../docs/recipes/), the guides [from NestJS](../docs/coming-from-nestjs.md) and [from tRPC and oRPC](../docs/coming-from-rpc.md) and [writing a package](../docs/writing-a-package.md), run against Hono, tRPC, oRPC, NestJS, TanStack Form, vitest and jest | Neither: it is the suite of the docs | `bun run test:interop`     | Its own tests, which also check that each page contains the code of its file                                                                            |

"Copy" means the example runs on its own once taken out of the repository (see "Taking it out of the repository" in its README). "Read" means it is an evaluation or a reference, not a starting point.

## Starting a project

For a new project, use the template, not an example:

```bash
bun create afora my-app       # or: npm create afora@latest my-app -- --template drizzle
```

[`create-afora`](../packages/create-afora/README.md) copies a small tested project with the domain of the [quick start](../README.md#quick-start), already generated. Each template stores differently, and the example closest to it is:

| Template   | Stores in                                                           | Closest example                                                                                                                  |
| ---------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `memory`   | memory                                                              | [`interop/from-json`](interop/README.md): an `afora.json` generated and served, with nothing else to run                         |
| `drizzle`  | SQLite through [`@afora/drizzle`](../packages/drizzle/README.md)    | [`blog`](blog/README.md): the same provider and the same `afora generate`, with more entities                                    |
| `dynamodb` | a table through [`@afora/dynamodb`](../packages/dynamodb/README.md) | none yet: see the [package](../packages/dynamodb/README.md) and the [template](../packages/create-afora/README.md#the-templates) |

The index lists what each example does today.
