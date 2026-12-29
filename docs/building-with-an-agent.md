# Building with an agent

An agent can write an afora application the way a person does, in TypeScript. It can also write it as data: an [`afora.json`](afora-json.md) that [`@afora/mcp`](../packages/mcp/README.md) validates and turns into TypeScript with `@afora/codegen`. This guide sets that up, and shows what you review and what CI checks. The rules the agent declares (a unique email, a masked password, who may call what) are enforced by the runtime, so a review reads declarations instead of searching handlers for what was forgotten.

A project already written in TypeScript does not need an `afora.json`: install as below, then go to [A project written in code](#6-a-project-written-in-code).

## 1. Install

One command, in the directory of the project (an empty one too):

```bash
bunx @afora/cli init                  # or: npx @afora/cli init
```

It finds the client by its files (`CLAUDE.md`, `AGENTS.md`, `.cursor/`, `.codex/`), writes what the client needs, then installs `@afora/core`, `typebox`, `@afora/cli` and `@afora/mcp` with the package manager of the project. With no such file it asks in a terminal, and a script names the client: `--agent claude`, `agents`, `cursor` or `codex`. It uses the network and changes `package.json`; `--no-install` only writes the files. What it writes:

- the MCP entry of the client (`.mcp.json` for Claude Code, `.cursor/mcp.json` for Cursor, `.codex/config.toml` for Codex), which starts `bunx @afora/mcp --project .`, or `npx -y @afora/mcp --project .` on a machine without Bun; `agents` writes no entry, so add the server to that client yourself (below);
- a short block of instructions (`CLAUDE.md`, `AGENTS.md` or a Cursor rule), the same lines the server gives a client that connects;
- an `afora:check` script in `package.json` that runs `afora check` and `afora generate --check`, which writes nothing and fails when a generated file differs from what the spec gives; add `--app src/domain/application.ts#App` to include `schema check`. A `check` script of your own is never touched;
- in an empty folder, a `tsconfig.json`, with `typescript` among the packages, so that the first `generate` type-checks. A project that exists never gets one.

The block says what to call, not what to read:

```text
- afora.json describes the application; never edit its generated code.
- New application: afora_from_contract if the brief has HTTP routes; else afora_catalog, then afora_spec_write with `generate: true`.
- Change: afora_spec_read with `about`, then afora_spec_upsert with `ops` and `generate: true`.
- `written: false`: fix the `issues` and call again.
- A project in code, without afora.json, stays in code.
- Rules: afora://spec/guide. Unsure of a part: afora_docs with `need` first.
- With afora.json, run the `afora:check` script before finishing.
```

Run it with `--dry-run` first to read what it would write and install, and with `--no-install` to install by hand. A file that exists is merged, not replaced: the other servers of the client stay, and the instructions live between two markers, so a second run changes only that block, and changes nothing when it is up to date. Keep your own text outside the markers, as the block is rewritten on each run. An `afora` entry or an `afora:check` script you changed by hand is refused, and nothing is written, unless you pass `--force`. No afora package has an install script, so installing them runs no script of afora, and this command is the step to audit. See [`afora init`](cli.md#afora-init).

### With Codex

Codex reads the `.codex/config.toml` of a project only once you trust the project. To check the setup:

1. In the project, run `bunx @afora/cli init --agent codex`.
2. Start `codex` there and trust the project when it asks.
3. Type `/mcp`: the server `afora` is listed, with its tools.
4. Ask for a small application, such as "with afora, notes with a title, created and listed over HTTP". The request has HTTP routes, so the instructions `init` wrote send the agent to `afora_from_contract` first, after `afora_spec_read` at most, and then to a write of what it drafted. At the end `afora.json` and the generated code are there.
5. Run `bun run afora:check`: it exits `0`.

A version that is not on npm yet is tried from a checkout of afora, with `bash scripts/codex-session.sh`: it builds the packages, makes a project outside the repository that runs them, and prints these steps with a `session.md` to fill in.

### By hand

With Claude Code:

```bash
claude mcp add afora -- bunx @afora/mcp --project .
```

Any MCP client that starts a stdio server takes the same command:

```json
{
	"mcpServers": {
		"afora": { "command": "bunx", "args": ["@afora/mcp", "--project", "."] }
	}
}
```

The server runs on Node (`npx @afora/mcp`) as well. Importing your TypeScript needs Bun on the `PATH`: `afora_extract` does it, and `afora_project` when it is given an application (`--app` or `app`). `afora_generate` type-checks with the TypeScript installed in the project (`node_modules/typescript`), run by the server's runtime; without it the result says so and nothing is type-checked. The flags are in the [command line reference](cli.md#afora-mcp).

## 2. Ask for a change

Ask in domain terms: "a blog with users who sign up with an email and a password, posts with a unique slug, only the author may publish a post, served over HTTP with an OpenAPI document". In a client that lists the prompts of a server as commands, `afora:new` and `afora:change` start the same way: each takes what you want in one argument and tells the agent the calls to make. The server's guide (the resource `afora://spec/guide`) tells the agent the workflow and the rules that keep an application correct, and which parts of a spec to leave out, since they are derived; [afora.json for an agent](agent-guide.md) has the details; the tools keep it on that path:

| Step | Tool | What the agent gets |
| ---- | ---- | ------------------- |
| 1 | `afora_spec_read` | The spec as it is, with its issues, or how to create it; with `about`, one declaration and what it refers to. `afora_project` gives the project as a map: entities, operations, their routes and who may call them. |
| 2 | `afora_from_contract`, when you give a route table | A draft of the spec, what was inferred and what it has to ask: see [From a route table](#from-a-route-table). With it, the next two steps are one call. |
| 3 | `afora_catalog` | The names a spec can use, by section; with `about`, what one of them is and the cards that use it; with `section`, its entries and rules: the std properties and record plugins, reserved keys, repository rules, the providers and stages. |
| 4 | `afora_spec_write` for a new application, `afora_spec_upsert` for a change | The whole spec at once; for a change, a patch of what changes (`ops`) or one declaration at a time. The whole spec is validated on each write, and an invalid one is not written. `afora_schema` gives the shape of a kind of declaration when the agent needs it. |
| 5 | `generate: true` on the write, or `afora_generate` | The TypeScript, written into `output.dir`, and the type errors of the generated files, which the agent fixes in the spec. |
| 6 | `afora_diagram` | The entities, the operations or the events as a Mermaid or PlantUML diagram, to show what the change did. |

A refused write answers every issue, each with a path and a stable `code`; `afora_spec_validate` gives them for a draft, without writing. A write repairs what has one safe fix, such as a repository with the name of another declaration, and says what it changed under `repaired` ([Fixes](reference/spec-issue-codes.md#fixes)). When a whole write changed one declaration only, the answer says in one line (`hint`) that `afora_spec_upsert` does it without sending the rest. When the whole write creates a spec with six or more use cases that declare a `route`, the line says that `afora_from_contract` drafts one from a route table, for next time.

Each write also answers `guarantees`, which compares the spec before and after: `lost` lists an owner, an access, a transaction, a 409 or a masked field the change drops, or a token or a link that now lives longer, and `added` what it brings. A patch (`ops`) that loses one is not written until the agent sends those lines back in `accept`, so a guarantee goes on purpose and not as a side effect. The other writes only report it, so read `lost` in a review. It compares what the spec declares and does not run it: a check in your own code, or one of a key that an earlier step set in a related entity or in a child loaded with `include`, is not told, so a change to the steps before a check deserves a look at `added` too ([what it compares](../packages/mcp/README.md)).

Steps 4 and 5 fit in one call: with `generate: true`, a write that is valid also generates and type-checks, and answers a `receipt` of what the spec declares (the routes with their access and owner, the commands in a transaction, the unique keys, the masked fields, the warnings that remain) and `next`, which is `"done"` or the one step left. It lists declarations; your tests still say how the application behaves.

When the agent needs to know how something works (`access`, routes, events), `afora_docs` answers from the documentation packaged with the version it runs, rather than what it remembers of another one: with `need`, a rule and a fragment of `afora.json` for one thing to do; with `name`, a page or a section.

With a question rather than a name ("which use cases can create an `Order`?"), `afora_search` ranks what the project declares and the documentation against it, and gives the few that answer with their text, experimental. It ranks by words; with `--embedder` in the `args` of the server, by meaning too, with a model that runs on your machine ([search by meaning](../packages/mcp/README.md#search-by-meaning)).

The server never writes an invalid `afora.json`, so the agent cannot leave it half broken between two calls. A rule that does not fit a declaration goes in a function the spec imports (`{ "import": "./rules.ts#canPublish" }`): see [When steps are not enough](afora-json.md#when-steps-are-not-enough).

An access that asks only for a caller lets each one reach what belongs to another. `afora_project` and `afora_spec_validate` say so in `notes` (`owner_not_declared`), for a standard use case, or one of steps that finds or writes by an id of its input, that reaches an entity with an owner and does not compare it with the caller. Of an entity that steps find by another key (`findBy<Key>`) or in a list (`findMany`) it says nothing: review those yourself. It is a hint, and the spec stays valid. In a standard use case, declare the `owner` option. In steps, compare the owner of the row with the caller in an `ensure`: an `access.owner` alone proves who calls, not that the row is theirs. A write over many rows needs the owner, or a key you compared with the caller, as an equality of its `where`: beside an `or`, or in each of its branches. When the operation is for administrators, declare the `scopes` it asks for. Each silences it. Code written by hand is not read, so review the owner there yourself ([when it is told](reference/spec-issue-codes.md#notes)).

### Calling what was built

Start the server with `--probe` and it has one more tool, `afora_probe`. It generates the application of `afora.json` on repositories in memory, runs it in a subprocess and calls each HTTP operation as its declaration allows, then as it refuses: with no token, as another caller, with a key that is not declared, with a unique key twice, past a limit with several calls at once. The answer is `ok` and how many checks ran, with `failed` for what did not hold and `skipped` for what it could not check. When nothing failed and something was skipped, it says `partial` and not `ok`.

It checks what the spec declares, so an owner nobody declared is not reported, and it does not replace the tests of your rules. It needs Bun on the `PATH`, and it runs only code generated from the spec: a spec that imports a module of the project, or uses a package other than `@afora/core`, `@afora/hono`, `@afora/elysia` and `typebox`, is refused. The packages are those the project resolves, the `paths` of its `tsconfig.json` included.

### From a route table

When you know the HTTP contract, give it: a Markdown table of the routes (method, path, token, body, success, errors) as your document has it, or a line per route. `afora_from_contract` compiles it into a draft, with no model: the same table gives the same spec. It infers what HTTP and the names say, and answers two lists:

- **What it assumed**, a line for each guarantee it adds: a password that is stored hashed and masked, a unique email, who created something taken from the token and never from the body, a limit counted in the transaction that adds one, the routes anyone may call.
- **What it has to ask**, as multiple choice. A question that decides a guarantee (who may read or change something, whose tenant it is, what a limit counts, whether a key is a secret) has no default, and nothing is written before it has an answer. The agent answers from what you wrote, and asks you the rest.

```text
Loan { status: active|returned = active }
POST /members { name, email, password } -> 201 { member } | 409
POST /login { email, password } -> 200 { member, token } | 401
POST /books token { title, copies: integer >= 1 } -> 201 { book }
POST /books/{bookId}/loans token -> 201 { loan } | 404 | 409 no copies left
POST /loans/{id}/return token -> 200 { loan } | 404 | 409 already returned
```

For this contract it asks who may return a loan, who may borrow a given book, and whether a returned loan still counts against the copies. A token column that says `owner` answers the first kind in the table itself.

A route whose rule it does not know is left out and named, with why, for you or the agent to write; it is never served without its rule unless you answer so. Every piece of the table is named by an assumption, a question or the list of what was left out: none is dropped in silence. A draft that would replace a declaration your project has lists what it would lose, and is written only when the call names it in `replace`. A text with no routes gives questions and no draft. Read the assumptions as you would a pull request: they are what the table did not say. The forms it reads are in [afora.json for an agent](agent-guide.md#from-an-http-contract).

## 3. Review it

What changed is two things, both in the diff:

- **`afora.json`**: the declarations. This is where a review spends its time: an entity's `unique` and `sensitive` keys, a repository's `actions`, a use case's `access` and `route`, an output's `statuses`.
- **The generated code** under `output.dir` (`src/domain` by default). Each file starts with `// Generated by @afora/codegen from afora.json. Do not edit.`, and `generate` only overwrites or removes files that carry that line. A file of yours is never replaced.

A picture helps when the change touches the model: `bunx afora diagram --view operations` prints the commands, use cases, routes and access of the spec as Mermaid, which GitHub renders inside a `mermaid` code block of a pull request or a Markdown file (`--view entities` for the entities and their relations, `--view events` for events and publishers). The output is sorted and has no dates, so a diagram you commit changes when the application does, not on each run. The names of its nodes are not part of the contract, so a new version of afora may redraw it.

Behavior you add by hand lives in files of your own: extend a generated class, or point the spec at a function or class with `import`. Both survive the next `generate`.

## 4. Keep it honest in CI

Three checks keep the spec, the code and the database in step. With Bun (`npx` in place of `bunx` on Node; `schema check` imports TypeScript, so Node >= 22.18, where type stripping is on by default):

```bash
bunx afora check                                       # the spec is valid
bunx afora generate && test -z "$(git status --porcelain)"  # the committed code is what the spec gives
bunx --bun afora schema check src/domain/application.ts#App  # a change to an entity declares what its stored rows need
```

The second line fails when someone edited a generated file or the spec without generating again, including when `generate` writes a file that was never committed. The third compares the entities with the committed `afora.lock.json` ([Schema evolution](schema-evolution.md#from-commit-to-production)).

## 5. Providers and servers the spec can name

A spec names its provider and its stages by name: `inMemory`, `select` and `openapi` are built in. Others come from catalogs, which the companion packages export. Give the server a module of the project that gathers them:

```ts
// afora.catalog.ts
export { providers } from "@afora/drizzle";
import { stages as hono } from "@afora/hono";
import { stages as ws } from "@afora/ws";
export const stages = [...hono, ...ws];
```

```bash
claude mcp add afora -- bunx @afora/mcp --project . --providers afora.catalog.ts --stages afora.catalog.ts
```

Pass the same flags to `afora check` and `generate` in CI. `afora_catalog` then lists `drizzle`, `hono` and `websocket`, and the agent can write `"provider": { "use": "drizzle", ... }` or a `{ "sink": "hono" }` stage.

## 6. A project written in code

Without an `afora.json`, start the server with `--app src/app.ts#App`. `afora_project` then reads the application directly, hand-written use cases, `@Route` and `@Access` included, and the server instructions and the guide tell the agent to add to such a project in TypeScript, in the style it finds there, and not to create an `afora.json`. The declarations hold the same guarantees in both forms. When a project has both, `afora_project` lists where they differ.

## 7. What the server will not do

The input of the server comes from an agent and is treated as untrusted. Every write stays inside `--project`; an `import` or `extends` that leaves the project, or names a module built into the runtime, is refused with `outside_project`, and a package named by `extends` is read only from the project's own `node_modules`; nothing an agent sends to this server is executed, it can only name files of the project to import. The full trust model is in the [package README](../packages/mcp/README.md#safety).

afora runs code an agent wrote in one place only, and only when you build it: `execute_code`, the tool of [code mode](#code-mode-opt-in) on the MCP server of your own application. Nothing registers it by default.

No tool reads the network. An agent may write a [remote](afora-json.md#deployed-applications-as-services), a deployed afora application referenced by the URL of its contracts, but only `afora generate` (or `afora client --from <url>` for a client), run by a person in a terminal, fetches that document; `afora_spec_validate` checks the reference without reading it, and `afora_generate` writes the service from the pin `afora generate` left beside the spec (`remote_unpinned` without one). What a remote gives is contracts, never code: a document with an `import`, a `run` or a step is refused with `remote_code`, nothing is written, and nothing of it is passed to `import()`, `eval` or `new Function`. Credentials are named in the spec as environment variables (`{ "env": "PAYMENTS_TOKEN" }`) and stay in the environment of the caller.

## The other direction

`@afora/mcp` also turns an application into MCP tools: the `mcpTools` sink serves the operations of an output to an agent, with the same validation, access checks and masked responses as HTTP. See [Expose an output as MCP tools](../packages/mcp/README.md#expose-an-output-as-mcp-tools).

### Code mode, opt-in

`codeModeTool(mcp, { executor })` of `@afora/mcp/experimental` adds `execute_code` to the tools of an `mcpTools` output. An agent sends the body of an async function that calls your tools as functions, typed by `toTypeScript`, and gets back the one value it returns. The code runs in a sandbox (`cloudflareExecutor`, on Cloudflare's Dynamic Worker Loader, or another `Executor`). What it guarantees:

- only an authenticated caller runs code: without a principal `execute_code` answers the same 401 as an operation with an `access`, unless you set `allowAnonymous: true`, which is dangerous and meant only for a local server with one trusted caller;
- each inner call runs with the authority of the caller of `execute_code`, through the same validation, access checks and masking as an outer call, and answers the same 401 or 403; the code cannot choose another caller;
- no network, no file system, no module loading and no environment: the code sees the tools and an allow-list of globals;
- time, memory, inner calls, the result and the code have limits with defaults, and exceeding one ends the execution with a problem;
- masked values stay masked, in the result and in the logs, and each inner call is logged and traced with the request of the outer call.

It is experimental and outside the compatibility policy until the security hunt of this surface closes with no open finding and its test kit passes for the Cloudflare executor in CI. See [Code mode](../packages/mcp/README.md#code-mode-experimental).
