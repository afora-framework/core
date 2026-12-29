# Changelog

## Unreleased

- `sse.access` takes `secondFactor` (experimental): a stream opens only for a caller who signed in with a second factor. The package now needs `@afora/core` 27.2.0-beta.8 or later (#668).

## 27.2.0-beta.7 — 2026-12-28

- A request with `"parts": true` gets each part under its id, then the answer, and `{ "cancel": id }` aborts it (experimental). Closing the socket aborts its calls. The option `maxStreams` caps the calls with parts one session runs at once, 32 unless given (#675).

## 27.2.0-beta.6 — 2026-12-27

- `redisHub({ client })`, in the entry `@afora/ws/redis` (experimental): a hub that reaches the sockets of every process, over the publish and subscribe of Redis, with the client given by the application (#673).
- `hubContract`, in the entry `@afora/ws/testing` (experimental): the test kit of a `WsHub`, passed by `wsHub()`, `redisHub()` and the recipes of the README for Bun's `server.publish` and a Durable Object (#673).
- `sse(options, hooks?)` (experimental): a stage before a sink that serves HTTP, which adds a stream of server-sent events with those of the hub (#674).
- Live queries (experimental): the option `live` of `sse` and `websocket`, and `eventStreamLink` and `webSocketLink`, in the entry `@afora/ws/client`, for the option `live` of `clientOf` (#369).
- `roomsOf({ name, hub, rooms })` (experimental): rooms whose members know of each other, in every process of the hub, for the hook `rooms` of `websocket`; and `alive()` of a session, which an object of your own typed as a `WsSession`, such as a test double, needs too (#672).
- A stage with `live` refuses, when it is built, a live query whose input a record declared later made sensitive (#369).
- An event that comes from an outbox has the id of its delivery in the push, `eventId` (#674).
- `authorize` of a session is given its principal, as a third argument (#674).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

- The `inputSchema` of an operation does not require a key that a record derives (#416).
- A message refused by a limit answers a problem of status 429, with `code` and `retryAfter` (#272).

## 27.2.0-beta.3 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.2 — 2026-12-21

- A message takes `idempotencyKey` beside `op`, for an operation declared `idempotent`: the same call sent again gets the first answer (#371).
- A standard `update`, `delete` or `restore` of a versioned entity takes the `version` it expects, and the problem of a stale one has the entity as stored now in `current` (#371).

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

- The package.json has an `"afora"` field with the `stages` the package exports (#318), which `afora check`, `afora generate` and `@afora/mcp` read in the packages a project depends on: no catalog flag is needed for it. A test keeps the field equal to the export. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.0.0. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.5 — 2026-11-24

### Fixed

- A session holds at most 1000 topics: past that, a new subscription is a 403 `WsTopicForbidden`, the answer to a topic that is not allowed. A topic the session already holds does not count twice, and unsubscribing frees a place. (SEC-30)
- A topic is at most 512 bytes (UTF-8): a longer `subscribe` or `unsubscribe` is a 400 `InvalidWsMessage`, before the topics of the options and `authorize` are asked, so the topics a session holds stay bounded in size as in number. (SEC-36)

## 27.0.0-rc.4 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.3 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### A status chosen at run time (#116)

- A call of a use case that returns `withStatus(status, body)` replies with the body as its `value`: the status is HTTP only.

### Added

- The sink enforces the `access` of use cases (#60): the caller is the `principal` a session was opened with (`endpoint.session(socket, { principal })`, also in the `extra` of `handle`), else what the `authenticator` hook gives (`websocket(options, { authenticator })`, type `WebSocketHooks`, whose `request.header(name)` reads the values of the session). Without one, an operation with an access answers a 401 problem.

### Added

- First version. `websocket(options)`, a sink for `outputOf` that serves the operations over a JSON message protocol (`{ id?, op, input? }` → `{ id, value }` or `{ id, problem }`), with the context from the values of a session, masked responses and problem errors with the status of `statusOf`. `endpoint.session(socket, { values, hub, authorize })` adds topic subscriptions (`{ subscribe }`, `{ unsubscribe }`) limited by `subscriptions.topics` and `authorize`; `wsHub()` is an in-memory hub that is also an `IEventPublisher`, so `publishEvents` pushes domain events to the subscribers of a topic. Runtime-agnostic: adapters for `Bun.serve`, Hono's `upgradeWebSocket` and Workers are a few lines (see the README).
- `WsStages` (`stageCatalogOf(websocket)`) and `stages`, the catalog entries codegen reads (`--stages @afora/ws`).
