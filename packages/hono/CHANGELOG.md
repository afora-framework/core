# Changelog

## 27.2.0-beta.7 — 2026-12-28

- The options `sitemap` and `feed`, experimental, serve a [sitemap and feeds](../../docs/feeds.md) beside the routes, with `HEAD` and conditional requests (#679).
- Sends the parts of a use case that answers in parts as server-sent events, to a request that asks for them (#675).

## 27.2.0-beta.6 — 2026-12-27

- Serves the streams of the stages before it, such as `sse` of `@afora/ws` (#674).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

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

- The peer range takes hono 5 beside hono 4.13.14 or later. The tests of the sink pass on both.

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

- The package.json has an `"afora"` field with the `stages` the package exports (#318), which `afora check`, `afora generate` and `@afora/mcp` read in the packages a project depends on: no catalog flag is needed for it. A test keeps the field equal to the export. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

### Added

- The `auth.check` option of the core (`{ repository, versionFrom }`) and the `repositories` hook: on each request with a token, the sink reads the entity of the token and answers 401 once its token version changed or it is gone. Inside an application, the repository it names is the application's (#193). See [Checking the token on each request](../../docs/auth.md#checking-the-token-on-each-request).
- `mountMcp(app, path, tools)` mounts the tools of an `@afora/mcp` output, over Streamable HTTP and stateless, at a path of the Hono app of the `hono` sink, beside its routes. The tools answer 401, 403 and 405 themselves. See [Serve MCP tools on the same app](README.md#serve-mcp-tools-on-the-same-app) (#245).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.5 — 2026-11-24

### Security

- **Breaking.** Every input key of a webhook operation comes from the signed body: a webhook whose route reads an input key from the path, the query, a header or a cookie throws `InvalidOutputStage` when the app is built. The README says which values a webhook can be deduplicated on. See [Webhooks](README.md#webhooks). (SEC-37)

## 27.0.0-rc.4 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.3 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### Added

- File uploads (#118): an input that holds a file (`ctx.fileOf`) is read from a `multipart/form-data` body with `c.req.formData()`.
- The package passes `httpProviderContract` of `@afora/core/testing`, with `@afora/fastify`, `@afora/express` and `@afora/elysia`.
- The option `auth: { jwt: ... }` (experimental) authenticates callers from a JSON Web Token.
- Hooks, the second argument of `hono(options, hooks)`, for what JSON cannot hold: `authenticator` (who calls, from the request: a `Principal` or `null`), `middlewares` (Hono middlewares run before every route) and `app` (a Hono app to add the routes to). The type `HonoHooks` is exported.
- An operation whose use case declares an `access` is enforced: it asks the `authenticator` and answers a 401 or a 403 problem; without the hook it answers 401.
- The route a use case declares (`route` or `@Route`) is served, with the input keys it reads from the query, headers and cookies.
- `webhooks`: `{ [operationId]: { scheme, secret, header?, encoding?, prefix?, tolerance?, unknownKeys? } }` verifies the signature of each request to those operations over the raw body before parsing it, for the schemes `"stripe"`, `"github"`, `"standard-webhooks"` and `"hmac-sha256"`, with Web Crypto (Bun, Node, Workers). The secret is read from the request bindings, then `process.env`; a list of variables allows rotation; `tolerance` guards timestamped schemes against replays (300 s by default). A bad signature is a 401 problem `InvalidWebhookSignature`, a missing secret a 500 `WebhookSecretMissing`; both are exported. `unknownKeys: "strip"` drops the keys the input does not declare (`stripUndeclared` from `@afora/core`). The OpenAPI document lists the signature headers and the 401 of each webhook route. `verifyWebhook` is exported for routes written by hand.
- Path parameters: `route: { "Entries.get": { method: "get", path: "/entries/{slug}" } }` fills the input key `slug` from the path (decoded, coerced like the query), over the body or query.
- `route[id].status` (`200`, `201`, `202` or `204`; `204` sends no body), `responses: { [operationId]: { headers } }` for static headers of successes (such as `cache-control`), and `requestId: true | "<header>"`, which propagates the request's id or generates one (`crypto.randomUUID`) on every response, problems included.
- `context.variables: { [contextKey]: variableName }` reads what a middleware set with `c.set`, as it is, beside `context.headers`.
- `security: { schemes, operations?, default? }` reaches the OpenAPI document (`components.securitySchemes`, `security`); the sink does not enforce it.

### Changed

- The peer dependency on `@afora/core` is `>=0.0.9`: the sink is built on `compileRoutes`.
- The requests are handled by the route table of `@afora/core/adapters` (`compileRoutes`), shared with the other HTTP sinks, so this package needs a `@afora/core` that has it. Responses are the same; the body is serialized once instead of twice. `HonoOptions` extends `HttpOptions`.
- `route[id].path` rejects `:` and `*`, which were accepted and served as Hono patterns while the document showed them as text; write parameters as `{name}`.

### Fixed

- `stages` gives `kind: "sink"`, as documented, so codegen rejects `{ "transform": "hono" }`.

## 0.0.1 — unreleased (draft: dated when it is published)

### Added

- First version. `hono(options)`, a sink for `outputOf` that returns a Hono app: one route per operation (the routing of the `openapi` sink, `operationRoutes` from `@afora/core`), a JSON body for body methods and the query string for `get` and `delete` (scalars coerced to numbers and booleans where the input takes them), the context built from request headers (`context.headers`), `200` with the masked response (`outputValueOf`), problem+json errors with the status of `statusOf` and the output `statuses`, a 404 problem for unknown routes, and the OpenAPI document of the same operations at `docs.path`.
- `HonoStages` (`stageCatalogOf(hono)`) and `stages`, the catalog entries `{ name, module, export }` that codegen reads.
