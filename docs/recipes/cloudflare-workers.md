# Running on Cloudflare Workers

You want an afora application served by a Cloudflare module worker, with its environments validated before the first request and the bindings of the worker at hand in a service. [`@afora/workers`](../../packages/workers/README.md) makes the worker from any `fetch`-style app; the HTTP output here is built with [`@afora/hono`](../../packages/hono/README.md). The package is experimental, and no maintainer has deployed this recipe yet (see [Not covered](#not-covered)).

```bash
bun add @afora/core @afora/hono @afora/workers hono typebox
```

## `wrangler.jsonc`

```jsonc
{
	"$schema": "node_modules/wrangler/config-schema.json",
	"name": "notes",
	"main": "src/worker.ts",
	"compatibility_date": "2026-12-01",
	"compatibility_flags": ["nodejs_compat"],
	"minify": true,
	"vars": { "STAGE": "production" },
	"kv_namespaces": [{ "binding": "LAST_NOTE", "id": "<the id of your namespace>" }]
}
```

The worker needs the two settings below. From a `compatibility_date` of `2026-08-04` the platform turns `nodejs_compat` on by itself; the flag is here for an older date:

- **`nodejs_compat`** gives `AsyncLocalStorage`, which the services of a call follow across `await` ([Runtime](../runtime.md#per-application-and-per-call)).
- **A `compatibility_date` of `2025-04-01` or later,** with that flag, makes the platform put the string variables and secrets of the worker in `process.env`, where [`environmentOf`](../environments.md) reads them. No `source` is needed. Without them, a required variable is missing and every request gets the 500 described [below](#when-the-start-fails); the log says which setting is missing.

A secret is set with `bunx wrangler secret put <NAME>`, never written in `vars`.

## The worker

<!-- docs:code file: src/app.ts -->
```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	environmentOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { workerBindingsOf } from "@afora/workers";

/** The bindings of `wrangler.jsonc`, as far as this code uses them. */
interface Bindings {
	readonly LAST_NOTE: { put(key: string, value: string): Promise<void> };
}

// Read from `process.env`, which the platform fills.
const Variables = environmentOf(blueprintOf((ctx) => ({ STAGE: ctx.string })));

// `name` is declared, since a minified bundle renames the class.
class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note" },
) {}
const Notes = repositoryOf({ entity: Note, actions: ["create"] });

interface LastNote {
	remember(title: string): void;
}
const LastNoteService = serviceOf<LastNote>("lastNote");

class AddNote extends useCaseOf({
	name: "AddNote",
	blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string, stage: ctx.string })),
	route: { method: "post", path: "/notes" },
	dependencies: { env: Variables, notes: Notes, lastNote: LastNoteService },
}) {
	override async execute() {
		const note = await this.dependencies.notes.create(new Note(this.input));
		this.dependencies.lastNote.remember(note.title);
		return { id: note.id, stage: this.dependencies.env.STAGE };
	}
}

const Api = commandOf({ name: "Api", useCases: { add: AddNote } });
export const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono({ requestId: true })] });

export const App = applicationOf({
	name: "notes",
	entities: { Note },
	environments: { Variables },
	repositories: { Notes },
	provider: inMemoryProvider(),
	useCases: { AddNote },
	commands: { Api },
	outputs: { Http },
	services: {
		// Made for each call: the bindings are those of its request.
		lastNote: (scope): LastNote => {
			const worker = workerBindingsOf<Bindings>(scope.native);
			return {
				// Written after the response, which does not wait for it.
				// Outside a worker, as in a test, nothing is written.
				remember: (title) =>
					worker?.ctx.waitUntil(worker.env.LAST_NOTE.put("title", title)),
			};
		},
	},
});
```

`src/worker.ts`:

<!-- docs:code file: src/worker.ts -->
```ts
import { workerOf } from "@afora/workers";
import { App } from "./app";

// Module scope: built once per isolate.
export default workerOf(App.outputs.Http.build(), { start: App });
```

```bash
bunx wrangler dev
bunx wrangler deploy
curl -X POST http://localhost:8787/notes -H "content-type: application/json" -d '{"title":"first"}'
```

`inMemoryProvider()` keeps the rows in one isolate, which the platform drops and multiplies as it likes: it is here so that the example has no database. Use a store every isolate reaches.

`workerBindingsOf(scope.native)` gives the `{ request, env, ctx }` of the request being answered, and `undefined` outside such a worker. `Bindings` is the type you give it, not checked against `wrangler.jsonc`.

## When the start fails

`start: App` runs `App.start()` before the first request, once per isolate, and requests that arrive meanwhile wait for the same attempt. If it fails, each gets a 500 `application/problem+json` naming at most the variables that are missing or rejected, `console.error` gets those names with the name of the error, and the next request tries again. A request waits `startTimeoutMs` (30 000 by default); an attempt that never ends is not replaced, so give the calls of a provider their own timeout.

With the Elysia output in place of Hono, the app needs `precompile: true` and a later date: see [With Elysia](../../packages/workers/README.md#with-elysia).

## Bindings a provider needs

`workerBindingsOf` is for a service, during a request. A [`providerFrom`](../applications.md) runs at the start and gets the variables of its environment, which are strings. For a binding that is an object, such as Hyperdrive or D1, import it there with `import { env } from "cloudflare:workers"`. A connection that holds a socket cannot be shared between requests in Workers: give the provider a client that opens its own per request, or one that speaks HTTP.

## Passwords

A worker has no argon2 that afora can find, so hashing or verifying a `Password` throws `PasswordHasherRequired` until you give one. `Password` needs a hasher that writes argon2 (`$argon2id$v=19$m=...,t=...,p=...$salt$hash`), and you give it with `configure({ hasher })`, once, at module scope, or with the `runtime: { hasher }` of the application. See [Password hashing](../runtime.md#password-hashing). This recipe does not have one yet.

<!-- docs:code isolated -->
```ts
import { configure, type PasswordHasher } from "@afora/core";

declare const hasher: PasswordHasher;

configure({ hasher });
```

Workers does not compile WebAssembly from bytes at run time, so a hasher built on WebAssembly has to import its `.wasm` file as a module. argon2 takes memory, of the 128 MB an isolate has, and CPU time: the settings `Bun.password` and Node use take 64 MiB.

## Limits of the platform

- **CPU time.** The Free plan gives a request [10 ms of CPU](https://developers.cloudflare.com/workers/platform/limits/). Password hashing is made to take time, so plan on a Paid plan for an API that hashes. Nothing here was measured on Workers.
- **Validators.** Workers refuses `new Function`, so TypeBox checks by walking the schema instead of compiling a validator ([Runtime](../runtime.md)). It accepts and refuses the same values, more slowly, which counts against that CPU time on large inputs and lists.
- **Names in a bundle.** `minify` renames classes, and a repository keys its storage by the entity's name: declare `name` on each entity, as above ([Records](../records.md)).

## Not covered

`scheduled` and `queue` handlers, and so the jobs, schedules and deliveries of an application, which nothing here runs; Durable Objects, which [`@afora/ws`](../../packages/ws/README.md) has for WebSockets; a D1 provider.

`@afora/workers` is experimental. Its tests run it in `workerd`, the runtime of Workers, in CI. To become stable it has to meet the [bar of the levels](../../VERSIONING.md#maturity), and a maintainer has to have deployed this recipe.

More: [Runtime](../runtime.md#deploying), [Applications](../applications.md) (`start()`), [Services](../use-cases.md#services).
