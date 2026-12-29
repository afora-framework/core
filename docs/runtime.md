# Runtime

afora runs on Bun (1.4.4 or later) and Node.js (22 or later), and loads in browsers and in Workers. The code you write is the same everywhere: what changes from one runtime to another is two services, password hashing and id generation, which `configure` replaces (with the clock, the counter of limits and the cipher), and the server that feeds requests to an output.

## What runs where

| Feature                                    | Bun            | Node 24.7+           | Node 22 to 24.6         | Browsers, Workers                                               |
| ------------------------------------------ | -------------- | -------------------- | ----------------------- | --------------------------------------------------------------- |
| Properties, blueprints, records, entities  | yes            | yes                  | yes                     | yes                                                             |
| Repositories, use cases, commands, outputs | yes            | yes                  | yes                     | yes                                                             |
| `Id.generate()` (UUID v7)                  | yes            | yes                  | yes                     | yes                                                             |
| `Password.hash` and `verify` (argon2id)    | `Bun.password` | native `node:crypto` | `configure({ hasher })` | `configure({ hasher })`                                         |
| `password.verifySync`                      | yes            | yes                  | with a hasher that can  | with a hasher that can                                          |
| `encrypted` keys of an entity              | yes            | yes                  | yes                     | yes, with the keys given to a cipher where `process.env` has none |
| `withRuntime` and `runtime` across `await` | yes            | yes                  | yes                     | Workers with `nodejs_compat`; browsers: up to the first `await` |

afora imports no `node:crypto`, no `Buffer` and no Bun API when it loads, so importing it never fails on a runtime that lacks them. What a runtime may lack is looked up on first use: the native argon2 of Node through `process.getBuiltinModule` (Node 22.3 and later), `Bun.password` on Bun. Ids use only `crypto.getRandomValues`, which every runtime has.

Validation is TypeBox: it compiles a validator with `new Function` where the runtime allows it, and checks by walking the schema where it does not (Workers, a page with a strict Content Security Policy), so the same code runs, more slowly there. `checkJsonSchema` and `jsonSchemaIssues` always walk the schema, since their schemas are known only at runtime ([Properties](properties.md#json)).

The companion packages say where they run in their READMEs: [`@afora/hono`](../packages/hono/README.md) and [`@afora/ws`](../packages/ws/README.md) use only web APIs (Bun, Node, Workers); [`@afora/fastify`](../packages/fastify/README.md) and [`@afora/express`](../packages/express/README.md) run where their server does (Node and Bun); [`@afora/elysia`](../packages/elysia/README.md) on Bun, and on Node 22.18 and later through Elysia's adapter; the CLIs of [`@afora/codegen`](../packages/codegen/README.md) and [`@afora/mcp`](../packages/mcp/README.md) on Node or Bun, with Bun (or Node 22.18 and later, where type stripping is on by default) to import TypeScript files.

## Password hashing

`Password` stores an argon2id hash (see [Standard properties](std-properties.md#passwords)). The hasher is chosen the first time one is needed, not at import:

1. On Bun, `Bun.password`, with argon2id.
2. On a Node that has native argon2 (24.7 and later), `node:crypto`, with the same settings as Bun's default (64 MiB of memory, 2 passes, parallelism 1), so a hash made on one verifies on the other.
3. Anywhere else, a hasher that throws `PasswordHasherRequired` on use, until you configure one.

The native Node hasher derives argon2id of version 19 only (the version Bun and most libraries write). A stored hash a default hasher cannot read (argon2i or argon2d on Node, another version, settings out of range, a salt or tag too short) verifies as `false`, after the same work as a wrong password, so `login` answers it as wrong credentials and in the same time. To accept such hashes, verify them with `Bun.password` or configure a hasher that reads them.

A hasher is an object with `hash(plain)` and `verify(plain, hash)`, both asynchronous, and optionally `verifySync(plain, hash)`. Without `verifySync`, `password.verifySync` throws `SyncVerifyUnsupported`; `password.verify` always works. On a browser, a Worker or an older Node, give afora any argon2 library that runs there, once, before the first password is hashed:

```ts
import { configure, type PasswordHasher } from "@afora/core";

// Any argon2id library that runs on the target, e.g. one built to WebAssembly.
declare const argon2: {
	hash(plain: string): Promise<string>;
	verify(plain: string, hash: string): Promise<boolean>;
};

const hasher: PasswordHasher = {
	hash: (plain) => argon2.hash(plain),
	verify: (plain, hash) => argon2.verify(plain, hash),
};

configure({ hasher });
```

The hash it gives must be a PHC string of argon2 (`$argon2id$v=19$m=...,t=...,p=...$salt$hash`), since that is what `Password` accepts.

## Ids

By default, `Id.generate()` and every entity that gets an `id` use a UUID v7 (RFC 9562): 48 bits of Unix milliseconds, then a counter for ids made in the same millisecond, then random bits. Ids sort in creation order, within one process too, which keeps database indexes compact and makes `findCursor` over `id` follow creation.

An entity can take another id strategy of its own with the `id` option of `entityOf`: `Uuid` (any UUID version, still generated as v7), `Key` (a natural key the input must hold), `Serial` (a positive integer the database assigns on `create`, through a provider with `capabilities.generatedIds`) or `idOf(property, generate?)`. See [Entities](entities.md#ids). The other entities keep UUID v7. No runtime service makes a `Serial` id: the generator is not called for it.

Replace the generator with `configure({ idGenerator })`. It makes the ids of the entities with the default id and of those declared with `Uuid`; for the default, its ids must still be UUID v7, since `Id` accepts nothing else. An id made by a generator you configured is validated as any value would be. In tests, a generator that counts makes ids you can predict:

```ts
import { configure, Id, resetRuntime } from "@afora/core";

let next = 0;
configure({
	idGenerator: () =>
		`01890000-0000-7000-8000-${String(++next).padStart(12, "0")}`,
});

Id.generate().value; // "01890000-0000-7000-8000-000000000001"

resetRuntime(); // the default hasher and generator again, and the id clock restarted
```

### The random source

The default ids read their random bits from `crypto.getRandomValues`, 64 ids at a time. Where the runtime has none, the first id throws `RandomSourceRequired`, whose message names the two ways to give one. React Native with Hermes is the usual case: install `expo-crypto` or `react-native-get-random-values` and load it before afora, or give afora the source itself, without touching `globalThis`:

```ts
import { configure } from "@afora/core";

// Any function that fills the array with random bytes: the one of expo-crypto,
// a native module, or a constant in a test.
declare function nativeRandomBytes(length: number): Uint8Array;

configure({ random: (bytes) => bytes.set(nativeRandomBytes(bytes.length)) });
```

`random` is a function that fills the `Uint8Array` it is given with random bytes. Like the other services it can be given to `withRuntime` and to the `runtime` of an application, and a source of one of those is used for every id made inside it, whatever the shared bytes already read hold. `configure({ random })` and `resetRuntime()` discard the bytes read ahead, so the next id comes from the source now in force. The source is only for the ids; passwords and tokens do not use it.

## Time

Every read of the current time goes through one clock: the `createdAt`, `updatedAt` and `deletedAt` stamps, the time properties (`DateTime.now()`), `publish()` and `archive()`, the millisecond of a default UUID v7, the `iat`, `exp` and `nbf` of a JWT and their checks, the windows of `limits` and `attempts`, the expiry of a query (unless `query.now` is given) and the `until` deadline of a walk. By default it is the platform's `Date.now()`. `configure({ clock })` takes a `Clock`, a function that returns epoch milliseconds; `manualClock()` of `@afora/core/testing` gives a `ManualClock`, one that moves only when told, by milliseconds or by a `ClockSpan` (`{ minutes: 16 }`):

```ts
import { configure, resetRuntime } from "@afora/core";
import { manualClock } from "@afora/core/testing";

const clock = manualClock("2026-01-01T00:00:00.000Z");
configure({ clock });

clock.advance({ minutes: 16 }); // a token signed before this has expired now

resetRuntime(); // the platform clock again
```

The logger's `at` keeps the real time: logs are about when things happened. The ids made with the default generator stay in order for the process even if the clock goes back: an id never takes a millisecond earlier than the last one, so moving the clock back does not reorder them.

## The counter of limits

**Experimental.** The [`limits`](auth.md#limiting-calls) of a use case and the option [`attempts`](auth.md#limiting-attempts) count in a `LimitCounter`: an object with `add(key, windowMs)`, `undo(key, resetsAt)` and `reset(key)`. By default each application has one in memory, `memoryCounter()`, and a use case that runs in no application uses one of the process. Several instances need one that they share: `configure({ counter })`. Applications of different names count apart in a shared counter: the name is in every key. Two of the same name, and outputs served without `applicationOf`, are one to it, so a sign-in in one would forgive the attempts at the other: give each a prefix of its own in the counter. [Limiting attempts](auth.md#limiting-attempts) has an example over Redis, and what happens when the store fails.

## The cipher

**Experimental.** The [`encrypted`](entities.md#encrypted-keys) keys of an entity are encrypted by a `Cipher`. The default is AES-256-GCM of Web Crypto, on Bun, Node, Workers and browsers alike, with a random nonce for each value. It takes its keys from the variable `AFORA_ENCRYPTION_KEYS`, read the first time one is needed: a list of `id:key`, each key 32 random bytes in base64.

```bash
openssl rand -base64 32
# AFORA_ENCRYPTION_KEYS="2027a:<the key>"
# to change it, the new one first: "2027b:<the new key>,2027a:<the key>"
```

The first key encrypts, and all of them decrypt. The id is stored in clear with each value, so it says nothing secret: 1 to 64 letters, digits, `_` or `-`. A key that is lost takes with it every value it encrypted: keep it where you keep your other secrets, and apart from the backups of the database.

Where the keys are not in `process.env`, as with a secret manager or a Worker without the `nodejs_compat` flag, make the cipher from them:

```ts
import { configure } from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";

declare const env: { readonly KEY_2027A: string; readonly KEY_2027B: string };

configure({
	cipher: aesGcmCipher({
		keys: { "2027b": env.KEY_2027B, "2027a": env.KEY_2027A },
		current: "2027b",
	}),
});
```

`cipher` also goes in the `runtime` of an application and in `withRuntime`. A key service (KMS) is a `Cipher` of your own: `currentKeyId()`, `encrypt(plain, { keyId, aad })` and `decrypt(data, { keyId, aad })`, over bytes. Three things are asked of it:

- **It authenticates.** `aad` says what the value is bound to, and the same bytes must be given to open it. `decrypt` answers `undefined` for data that was changed, that has another `aad` or whose key it does not have.
- **It gives other bytes each time** for the same value.
- **It throws only when it could not tell,** as when the service does not answer. The error is then `CipherFailed`, with the class of what was thrown and not its message, which may hold the value.

It is called once for each encrypted value read or written, so a page of 50 rows with two encrypted keys is 100 calls: a service on the network should give a data key that the cipher keeps in memory. `app.start()` encrypts and opens one value for each repository that has encrypted keys, and fails if it cannot. `configure` with no `cipher` leaves the one in force, and `resetRuntime()` puts the default back, which reads the variable again.

The repositories of an application use its cipher, or that of `configure` when it gives none, also when a use case of another application calls them: only a `withRuntime` around the call comes before it.

## `configure` and `resetRuntime`

`configure({ hasher, idGenerator, random, clock, counter, cipher })` replaces any of the services; a service it is not given stays as it is. The services are global to the process (or the isolate), so call `configure` once, at start, before the first password or id is made, and not per request.

`resetRuntime()` puts the services back to their defaults (the clock and the random source included, and the counter, which starts empty), chooses the hasher again on its next use, discards the random bytes read ahead, and restarts the clock of the id generator. A test that needs its own services is better served by the `runtime` of its application or by `withRuntime` (below), which leave nothing to reset; `resetRuntime` is for a test that called `configure`, so that one test's hasher does not leak into the next.

## Per application and per call

`configure` is one set of services for the process. Two narrower places take the same services, `{ hasher, idGenerator, random, clock, counter }`, and come before it, a service they do not give falling back to the next:

1. `withRuntime(services, fn)`, for the code `fn` runs;
2. the `runtime` of an application, for what the application runs: its use cases, commands, outputs and repositories, and the entities and passwords made in them (see [Applications](applications.md#runtime-services));
3. `configure`;
4. the defaults.

`withRuntime` runs `fn`, sync or async, and gives back what it returns. Calls nest, the inner one winning each service it gives, and the services in force before come back when `fn` returns or throws:

```ts
import { blueprintOf, entityOf, withRuntime } from "@afora/core";
import { manualClock } from "@afora/core/testing";

class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}

const note = withRuntime(
	{
		clock: manualClock("2030-01-01T00:00:00.000Z"),
		idGenerator: () => "01890000-0000-7000-8000-000000000001",
	},
	() => new Note({ title: "a" }),
);
note.createdAt; // "2030-01-01T00:00:00.000Z"
```

The services follow `fn` and the application's calls across `await` through `AsyncLocalStorage` of `node:async_hooks`, which Bun, Node, Deno and Workers with `nodejs_compat` have; it is looked up the first time a scope is entered, never at import. Where there is none (a browser), they cover the synchronous part of `fn` or of a call, up to its first `await`; what runs after it reads the services of `configure`. The scopes cost nothing until the first one is entered: until then reading a service is one check.

An application's services cover what it runs, from the use case on. What a sink does before calling a use case is not run by the application: the authenticator of a sink (a `jwt` verifying a bearer token, its `exp` and `nbf`) reads the clock of `withRuntime` around the request, or of `configure`, never the `runtime` clock of the application.

A different clock per application does not give the default ids a different order: the ids of one process stay in order whatever clock made them, so an id made after one of a later clock carries that later millisecond. Give each application its own `idGenerator` when its ids must follow its own clock.

## Deploying

<!-- docs:code file: api.ts
import { commandOf, outputOf } from "@afora/core";
import { hono } from "@afora/hono";

const Health = commandOf({ name: "Health", useCases: {} });
export const api = outputOf({ name: "Api", commands: [Health], pipe: [hono()] }).build();
-->

An output built with an HTTP provider is a server object of that framework: a Hono app, a Fastify instance, an Express app or an Elysia app. Deploying it is deploying that framework's app. With [`@afora/hono`](../packages/hono/README.md), the one that runs everywhere, and `api` the built output of `./api.ts` (as in the [docs index](README.md)):

**Bun.**

```ts
import { api } from "./api";

Bun.serve({ fetch: api.fetch, port: 3000 });
```

**Node.** With `@hono/node-server`, and `tsx` (or a build step) to run TypeScript:

```ts
import { serve } from "@hono/node-server";
import { api } from "./api";

serve({ fetch: api.fetch, port: 3000 });
```

**Workers.** With [`@afora/workers`](../packages/workers/README.md) (experimental), `workerOf` makes the module worker: it starts the application once per isolate and gives a service the bindings of its request. The worker needs the `nodejs_compat` flag and a compatibility date of `2025-04-01` or later, and a hasher if it hashes passwords. The whole setup is in [Running on Cloudflare Workers](recipes/cloudflare-workers.md):

<!-- docs:code context
import { applicationOf, commandOf, outputOf } from "@afora/core";
import { hono } from "@afora/hono";
const Api = commandOf({ name: "Api", useCases: {} });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono()] });
const App = applicationOf({ name: "app", commands: { Api }, outputs: { Http } });
-->
```ts
import { workerOf } from "@afora/workers";

export default workerOf(App.outputs.Http.build(), { start: App });
```

**Browsers.** Records, blueprints and `safeParse` work in the browser as they do on the server, so a form can validate with the same blueprint as the API ([Standard Schema](standard-schema.md)). Import only what the page needs: hashing belongs on the server.

**AWS Lambda.** With [`@afora/lambda`](../packages/lambda/README.md) (experimental), one handler serves API Gateway (REST and HTTP APIs), function URLs and Application Load Balancers, and starts the application once per cold start. Use the `nodejs24.x` runtime for the native argon2 hasher (24.7 and later). The bundle, the variables, a deploy template and the cost of a cold start are in [Running on AWS Lambda](recipes/lambda.md):

<!-- docs:code context
import { applicationOf, commandOf, outputOf } from "@afora/core";
import { hono } from "@afora/hono";
const Api = commandOf({ name: "Api", useCases: {} });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono()] });
const App = applicationOf({ name: "app", commands: { Api }, outputs: { Http } });
-->
```ts
import { lambdaHandler } from "@afora/lambda";

export const handler = lambdaHandler(App.outputs.Http.build(), { start: App });
```

A few things to check for every target:

- **Names in a bundle.** A bundler that minifies renames classes, and a repository keys its storage by the entity's name. Declare it: `entityOf(blueprint, { name: "User" })` (see [Records](records.md)). Code generated by `@afora/codegen` already does.
- **Environment.** `environmentOf` reads `process.env` by default, which Workers fills with the string bindings when the worker has `nodejs_compat` and a compatibility date of `2025-04-01` or later (give `source` otherwise). Let `await app.start()` validate every environment before the first request ([Environments](environments.md), [Applications](applications.md)).
- **One application per process.** `app.start()` makes the started application of the process (or isolate); a second one throws `ApplicationAlreadyStarted` unless it replaces the first.
- **Node smoke test.** This repository runs the built package on plain Node with `bun run smoke`; do the same with your own build if you deploy on Node but develop on Bun.
