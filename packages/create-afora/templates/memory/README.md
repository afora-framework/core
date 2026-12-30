# afora-app

An [afora](https://github.com/afora-framework/core) project, made by `create-afora` from the template `memory`: one entity (`User`), one use case (`Register`) and an HTTP API on Hono, the domain of the afora quick start. Repositories keep their data in memory, so nothing else needs to run.

```bash
bun install
bun run test        # the tests of tests/
bun run start       # the API on http://localhost:3000 (POST /api/users, GET /openapi.json)
```

## How it is made

- `afora.json` is the domain: the entity, the repository, the use case and its steps, the command and the HTTP output. Its `$schema` gives completion and checks in an editor.
- `src/domain/` is generated from it by `bun run generate` (`afora generate`). Do not edit it: change `afora.json`, then generate again.
- `src/hash-password.ts` is the one step written in code; `afora.json` imports it.
- `src/api.ts` builds the output `Api` with the probes, `src/server.ts` serves it on Bun and `src/shutdown.ts` ends it on a signal.
- `tests/accounts.test.ts` runs the API through `testApplicationOf`, on a store of its own, and `Register` through `execute` with a repository method replaced.

## Scripts

| Script              | What it does                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `bun run check`     | `afora check`, then `afora generate --check`: the spec is valid and src/domain/ is what it gives |
| `bun run generate`  | writes src/domain/ from afora.json                                                               |
| `bun run typecheck` | type-checks the project                                                                          |
| `bun run test`      | the tests                                                                                        |
| `bun run start`     | the server                                                                                       |

## In a container

`docker build -t app .`, then `docker run -p 127.0.0.1:3000:3000 app`: the image runs on Bun, as a user that is not root. `Dockerfile.node` is the same on Node (`docker build -f Dockerfile.node .`). `GET /health` says the process is up and `GET /ready` that its providers answer; on SIGTERM the server ends the open requests, stops the application and exits (`SHUTDOWN_TIMEOUT_MS`, 9000 by default). See [Run in a container](https://github.com/afora-framework/core/blob/main/docs/recipes/container.md).

## Next

The format of `afora.json` is in [afora.json](https://github.com/afora-framework/core/blob/main/docs/afora-json.md), the command line in [Command line](https://github.com/afora-framework/core/blob/main/docs/cli.md), and a guided tour in the [tutorial](https://github.com/afora-framework/core/blob/main/docs/tutorial.md). To store the data in a database, see [Repositories](https://github.com/afora-framework/core/blob/main/docs/repositories.md), or start from the template `drizzle` or `dynamodb`.
