# @afora/mcp

Repository declarations accept `deletion: "hard" | "soft"` (default `hard`), the actions `findMany`, `exists`, `findPage` and `findCursor`, and a `provider` (`"inMemory"`, `{ use, options }` or `{ import }`); the application's provider is the top-level `provider` of the spec (`afora_spec_write`). An invalid provider is an issue (`unknown_provider`, `invalid_provider`, `invalid_import`) and nothing is written. `afora_extract` takes `imports` (`provider`, `repositories.<Name>.provider`) for a provider created without `providerOf`. The tools validate the setting and preserve soft deletion when generating or extracting an application.

An [MCP](https://modelcontextprotocol.io) server (stdio) that lets an agent build a domain with afora: discover the catalog, edit an `afora.json`, validate it, generate the code with [`@afora/codegen`](../codegen/README.md) and get the TypeScript diagnostics of what was generated. The spec it edits is described in the [afora.json guide](../../docs/afora-json.md).

The project needs `@afora/core` and TypeBox (`typebox: ^1`) as peer dependencies; install them with `bun add @afora/core typebox`.

```bash
claude mcp add afora -- bunx @afora/mcp --project .
# or: afora-mcp --project <dir> [--app src/app.ts#App] [--providers afora.providers.ts] [--stages afora.stages.ts]
```

`--project` is the project directory (the current one by default); every write stays inside it. `--app` names an `Application` (`file.ts#Export`) to extract the spec from when the project has no `afora.json`. Importing the application needs Bun on `PATH`. `--providers` is a module (a path from the project) exporting `providers`, or a default export: an array of `{ name, module, export }` that `provider.use` may name besides the built-in `inMemory`; `afora_catalog` lists them. `--stages` is the same for the stages an output's `pipe` may name (entries `{ name, module, export, kind? }`; `select` and `openapi` are built in and listed under `stages`).

## Tools

| Tool                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `afora_catalog`       | What a spec can use, read from `@afora/core`: Std properties (flags and the `with` options each takes), record plugins, reserved keys, repository action rules, exception layers, core exceptions.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `afora_project`       | The project as a map, read-only: entities (with `id`: `{ strategy, wire }`, how their ids are made and their type on the wire), repositories, every operation with how it is implemented, its declared route and access, its `ids` (`{ input, response }`: each path that holds an id, such as `authorId`, `item.id` or `items[].id`, with its wire type, `"string"` or `"integer"`), and each output with the route every operation is served at and who may call it. Reads a TypeScript application directly (`--app` or `app`), with no `afora.json`, else the file; `source: "file"` reads `afora.json` even when there is an application. When the project has both, `drift` lists where they differ (declarations in only one, an operation implemented, routed or protected differently, another path in an output, an entity whose id strategy differs); `compare: false` skips it. A stage that `afora.json` names by an import (`{ "import": "./stages.ts#api" }`) is read from the application when it is known, so its sink, options and hooks show as for a stage written in JSON; with `compare: false` the application is not imported and the stage stays opaque. |
| `afora_spec_read`     | Reads `afora.json` with its issues; with no file and an `--app`, the spec extracted from that code (not written). With `spec`, a spec the root extends.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `afora_extract`       | Extracts the spec of an `Application` of the project (a Bun subprocess imports it). Writes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `afora_spec_validate` | Validates a draft `spec` (an object), the file on disk, or with `spec` as a path a spec the root extends and the specs that extend it; returns `{ valid, issues }`.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `afora_spec_upsert`   | Adds or replaces one declaration (`kind` + `name` + `declaration`; kinds include `exception`, `useCase` (with steps), `command` and `output`); validates the whole spec and writes only if it is valid. With `spec`, in a spec the root extends.                                                                                                                                                                                                                                                                                                                                                     |
| `afora_spec_remove`   | Removes one declaration; writes only if the spec stays valid. With `spec`, from a spec the root extends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `afora_spec_write`    | Replaces the whole spec (validated first); with `path`, a spec the root extends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `afora_generate`      | `dryRun: true` returns the files. Otherwise writes them, then runs `tsc --noEmit -p <project>` of the project's `node_modules/typescript` if there is a `tsconfig.json` and returns only the diagnostics of the generated files. With `spec`, generates a spec the root extends, under its own directory.                                                                                                                                                                                                                                                                                            |

`afora_extract` takes `imports` (`useCases.<Name>`, `useCases.<Name>.run.<name>`, `commands.<Name>.events`, `commands.<Name>.onEventError`, `outputs.<Name>.pipe.<index>`) for hand-written use cases, `run` functions, command handlers and stages. Resources: `afora://spec/schema` (JSON Schema of `afora.json`), `afora://catalog` and `afora://spec/guide` (a short guide for the agent: workflow, shape, rules). The `inputSchema` of each tool is JSON Schema derived from the same TypeBox schema as the spec.

### Specs the project extends

`afora_spec_read`, `afora_spec_validate`, `afora_spec_upsert`, `afora_spec_remove` and `afora_generate` take `spec`, and `afora_spec_write` takes `path` (its `spec` is the draft): the path, from the project directory, of the root `afora.json` (the default) or of a spec in its `extends` chain, at any depth (`packages/lib/afora.json`). The file is compared by its real path and must really be inside the project, outside `node_modules`; a spec the root does not extend, a file of the chain whose name is not `afora.json` (an `extends` that names `./package.json` does not make it a target), a missing file and anything else are refused with an error, and nothing is written. A string `spec` of `afora_spec_validate` is such a path, an object is a draft. The spec named is checked in its own chain, as its own `afora.json`: its `extends` and `output.dir` resolve from its directory, and it sees what it extends, not what extends it. A change that leaves it valid is written, even when it breaks a spec that extends it: the result has `written: true`, and the issues of the root (and of any spec between) come back in `issues`, each with the file it is in as `spec` (`{ "code": "unknown_type", "path": ["blueprints", "Order", "fields", "address", "type"], "spec": "afora.json" }`), so `valid` is false until they are fixed. `afora_generate` of such a spec writes under its own `output.dir`, from its directory.

## Expose an output as MCP tools

`mcpTools` is a sink stage of an afora output: it turns the operations of the output into MCP tools, so an agent can call your domain directly (the same operations `@afora/hono` serves over HTTP).

```ts
import { commandOf, outputOf } from "@afora/core";
import { mcpTools } from "@afora/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const Users = commandOf({ name: "Users", useCases: {} }); // your use cases go here
const Posts = commandOf({ name: "Posts", useCases: {} });

const Tools = outputOf({
	name: "Blog",
	commands: [Users, Posts],
	statuses: { Unauthorized: 401 },
	pipe: [
		mcpTools({
			name: "blog",
			version: "1.0.0",
			prefix: "blog_",
			context: { authorization: "authorization" },
		}),
	],
});

const mcp = Tools.build(); // { tools, call, register, server }
const transport = new StdioServerTransport(); // or any transport of the MCP SDK
await mcp.server().connect(transport);
```

- Options (JSON, so the stage can live in `afora.json`): `name`, `version` (of the server `server()` creates), `prefix`, `include` (operation ids; all by default), `context`, `auth` and `requiredScopes`.
- One tool per operation, named `{prefix}{command}_{operation}` in snake case (`blog_users_register`). The description is the operation one (plus `Deprecated.`) and `inputSchema` is the JSON Schema of the input, inline, with no `$ref`.
- A call runs `operation.invoke(args, { context, principal })` and answers one text content with the response as JSON (an array for a use case whose response is a list; no `structuredContent`, so it needs no wrapping); sensitive values are masked.
- **Access.** A tool whose use case declares an [`access`](../../docs/auth.md) checks the caller before it runs and answers a 401 or 403 problem. The caller is `extra.principal` of `call`, else what the `authenticator` hook gives (`mcpTools(options, { authenticator })`: its `request.header(name)` reads the values of the call), else the token of the `auth` option (`auth: { jwt: { secret: { env } } }`, read from the value `authorization`). With none of them such a tool always answers 401. Its description says what it requires, and a tool whose use case declares a route carries the hints `readOnlyHint` (a `get`) and `destructiveHint` (a `delete`).
- Errors answer `isError: true` with the RFC 9457 problem as JSON text; its `status` comes from `statusOf` (the output `statuses` first), and the `detail` of a 5xx is `"Internal error."` unless the output declares the exception. Invalid input is a 400 with `issues`, an unknown tool a 404.
- Context: `context: { token: "authorization" }` fills `context.token` from the value named `authorization` in `extra.values` of `call(name, args, extra)`. With `register`/`server()`, the values are the HTTP headers of the request (lower-case) and the string entries of the request `_meta`.
- The result is `{ tools, call(name, args, extra?), register(server), server() }`: `register` installs `tools/list` and `tools/call` on a low-level SDK `Server`, `server()` returns a new one with the `tools` capability.
- For codegen, `stages` and `McpStages` are exported (re-export them from a module of the project, `export { stages } from "@afora/mcp";`, and pass `--stages ./stages.ts`; the CLIs read the flag as a file): `{ name: "mcpTools", module: "@afora/mcp", export: "mcpTools", kind: "sink" }`.

## Serve over HTTP

`mcp.fetch(request)` serves the same tools to a remote client over Streamable HTTP, stateless, on web `Request` and `Response` (Bun, Node >= 22, Workers). Route one path to it:

<!-- docs:code context
declare const Tools: { build(): { fetch(request: Request): Promise<Response> } }; // the `mcpTools` output
-->
```ts
const mcp = Tools.build();

Bun.serve({
	fetch: (request) =>
		new URL(request.url).pathname === "/mcp"
			? mcp.fetch(request)
			: new Response("Not found", { status: 404 }),
});
```

A client then connects with `claude mcp add --transport http blog https://example.com/mcp`.

- Only `POST` is accepted; any other method is a 405 with `Allow: POST`.
- With an authenticator (the `auth` option or the `authenticator` hook, the same ones a tool call asks) the caller is identified before the handshake: no principal is a 401 with `WWW-Authenticate: Bearer realm="<name>"`, so the client sees the refusal at once instead of listing tools and failing inside each result. The whole endpoint is then private: every request needs a principal, even when every tool it exposes is public; the authenticator is asked with the first operation that requires access. Only headers reach the authenticator (`Authorization` or the header `auth.jwt.header` names): a token read from a cookie alone (`auth.jwt.cookie`) does not apply to MCP, over HTTP or stdio.
- `requiredScopes` (an option, a list of scopes) is a 403 with `error="insufficient_scope"` for a principal that lacks any of them. It needs an authenticator.
- Each tool still checks the access its use case declares.
- With `@afora/hono`, `mountMcp(app, "/mcp", mcp)` mounts it on a path of the app that serves the HTTP output.

## A project written in code

The server does not need an `afora.json`. Started with `--app src/app.ts#App`, it reads the application the project already has:

- `afora_project` imports the module in a Bun subprocess and reads `app.describe()`, so it sees hand-written use cases, `@Route` and `@Access`, and needs no mapping of what a spec cannot express.
- The guide (`afora://spec/guide`) tells the agent how to add to such a project: in TypeScript, in the style it finds, and then to call `afora_project` again to see the operation listed with its route and access.
- The guide also says when a use case is steps and when it is code: steps for a rule that is a sequence, a `run` step for one computed value, and an `import` use case as soon as the rule branches or loops.

## Safety

**The trust model.** The server runs on your machine, as you, for one project directory. Its input comes from an agent, and is treated as untrusted: a spec, a declaration or a tool argument may name a path or a module, and none of them may leave the project.

- Writes are confined to the project: paths are resolved, `..` and symlinks that leave the project are rejected (also for `afora.json` itself and for `output.dir`).
- **What a spec names stays inside it.** Every `{ "import": "<module>#<name>" }` (the function of a `run` step, a hand-written use case, the `before` and `after` of a standard one, a stage, a provider, a handler, a publisher) and every `extends` must be a package or a file inside the project: a relative module is resolved from `output.dir`, as the generated code imports it, and an absolute path or a URL is refused. So is a specifier a runtime would resolve elsewhere than the path it spells: a backslash, a percent-encoded character, a `?` or a `#` (Node and Bun resolve an import as a URL, where `\` is `/`, `%2e%2e` is `..` and `?` starts a query, so each relative module is also resolved as a URL and must land inside), a package path with a `.` or `..` segment (`pkg/../../x`), and a module built into the runtime (`fs`, `child_process`, `bun`), which is not a package of the project. A relative path through a symlink that leaves the project is refused, and so is one whose file only the runtime finds: every file it may load is checked (`../evil` is also `../evil.ts`, `../evil.js` is also `../evil.ts`, a directory is also its `index.*` and the entry points of its `package.json`, and an `extends` of a directory is its `afora.json`). `output.dir` cannot be in `node_modules` or `.git` (in any case, in any spelling a file system folds to them such as `node_moduleſ`, or through a link to one), and a spec extended by a path, at any depth, is held to the same rules from its own directory, its `output.dir` included (relative, no `..`, inside the project). The issue is `outside_project`, and such a spec is neither written nor generated from, even when `afora.json` was edited by hand. An `extends` outside the project is not read. A package named by `extends` is looked up in the `node_modules` of the project only (as Node would from the spec, but never above the project, in a package cache or the registry), and its spec, with what that spec extends, must really be inside `<project>/node_modules` or, for a workspace member that a link in `node_modules` leads to, inside the project (not a link out of it); otherwise the issue is `invalid_extends`.
- **The application file is inside it.** `--app` and the `app` of `afora_extract` and `afora_project` are confined the same way, and must be a module (`.ts`, `.tsx`, `.mts`, `.js`, `.mjs`) outside `node_modules` and `.git`. When the server was started with `--app`, `app` can only name another export of that module. A module that fails to import is reported by a code (`import_failed`, `not_an_application`, `extract_failed`), never with what the runtime printed: its source lines and what it threw stay out of the agent's reach (run `bun <file>` to see them); what afora cannot extract is still explained.
- **What it runs.** `afora_extract` and `afora_project` (with an application) import the module in a Bun subprocess, which runs the code of your project, as `bun src/app.ts` would; `afora_generate` runs the `tsc` of the project on it (`node_modules/typescript` of the project, with the server's runtime and `--pretty false`; never a `tsc` of a parent directory, the `PATH`, a package cache or the registry, so a project without TypeScript is not type-checked). Nothing an agent sends is executed: it can only name files of the project to import. An agent that can also write files in the project (with its own tools) can make the project run what it wrote; that is the permission you gave the agent, not the server.
- **What it answers.** The diagnostics of `afora_generate` carry the file, line, column, TS code and the message of `tsc` with its literals and quoted types redacted (`"…"`, `'…'`; a plain name such as `'ServiceFactory'` is kept, and so is one whose type arguments are plain names, `'ServiceFactory<unknown>'`): a type of a module of the project, such as a config written `as const`, can hold its values. A `tsc` that fails without printing a diagnostic is reported by its exit code only. A spec file that is not valid JSON is reported as such, never with what the parser quoted from it, and `invalid_extends` (one issue at `extends.<index>`, with no `unknown_type` for what the entry would have declared) names a file of the project from its root, and an entry that is an absolute path by its index (`extends entry 1 is an absolute path or a URL`), never by the path. Run `tsc` yourself for the full messages.
- **What it does not protect.** A package named in an `import` is resolved from the dependencies of the project; the server does not install packages and does not vet them. The server has no network access of its own and no authentication: it speaks stdio to the client that started it.
- A generated file is overwritten or removed only if it starts with the banner `// Generated by @afora/codegen from afora.json. Do not edit.`. If any file would be refused (it exists without the banner) nothing is written.
- Nothing else is touched. An invalid spec is never written.

## Programmatic use

```ts
import { createServer } from "@afora/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = await createServer({
	project: "/path/to/project",
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
	providers: [
		{ name: "drizzle", module: "@acme/drizzle", export: "drizzleProvider" },
	],
});
await server.connect(new StdioServerTransport()); // or any transport of the MCP SDK
```
