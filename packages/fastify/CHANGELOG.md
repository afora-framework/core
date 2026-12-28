# Changelog

## 27.2.0-beta.7 — 2026-12-28

- The options `sitemap` and `feed`, experimental, serve a [sitemap and feeds](../../docs/feeds.md) beside the routes, with `HEAD` and conditional requests (#679).
- Sends the parts of a use case that answers in parts as server-sent events, to a request that asks for them (#675).

## 27.2.0-beta.6 — 2026-12-27

- Serves the streams of the stages before it, such as `sse` of `@afora/ws` (#674).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

See the [root CHANGELOG](../../CHANGELOG.md) for what changed in `@afora/core`.

## 27.2.0-beta.3 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

A candidate of 27.2.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

See the [root CHANGELOG](../../CHANGELOG.md) for what changed in `@afora/core`.

### Fixed

- A request Fastify itself cannot read is an `application/problem+json` answer with its own status, no longer a 500: `RequestBodyTooLarge` (413), `UnsupportedMediaType` (415) and `InvalidRequestBody` (400, a wrong `content-length`). Any other error thrown outside an operation is still a masked 500, whatever its `statusCode`.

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

- The package.json has an `"afora"` field with the `stages` the package exports (#318), which `afora check`, `afora generate` and `@afora/mcp` read in the packages a project depends on: no catalog flag is needed for it. A test keeps the field equal to the export. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

### Added

- The `repositories` hook, for the `auth.check` option of the core: the repository it names, for an output served outside an application (#193). See [Checking the token on each request](../../docs/auth.md#checking-the-token-on-each-request).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.5 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.4. See the [root CHANGELOG](../../CHANGELOG.md).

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

- File uploads (#118): a `multipart/form-data` parser keeps the bytes, read with the platform `Request.formData()` for an input that holds a file (`ctx.fileOf`); no new dependency.
- A `multipart/form-data` body sent to a route without a file is read as text (a 400 `InvalidRequestBody`), not an empty input.
- The package (#75): `fastify(options, hooks)`, a sink that serves the operations of an output on Fastify, on the route table of `@afora/core/adapters` (`compileRoutes`). It takes the options of every afora sink that serves HTTP (`basePath`, `route`, `responses`, `requestId`, `security`, `docs`, `debug`, `context`, `auth`) and the hooks `authenticator`, `middlewares` and `app`. Exports `fastify`, `FastifyStages`, `stages` and the types `FastifyOptions` and `FastifyHooks`. It passes `httpProviderContract` of `@afora/core/testing`.
