# @afora/workers

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Runs an afora application as a Cloudflare module worker. `workerOf` takes anything with a `fetch(request, env, ctx)` (the Hono app an [`@afora/hono`](../hono/README.md) output builds, or any other) and returns the `{ fetch }` a module worker exports. It starts the application once per isolate.

```bash
bun add @afora/core @afora/hono @afora/workers hono typebox
# or: npm install @afora/core @afora/hono @afora/workers hono typebox
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module (no `node:*`, no `Buffer`).

Experimental. To become stable it has to meet the [bar of the levels](../../VERSIONING.md#maturity), and a maintainer has to have deployed [the recipe](../../docs/recipes/cloudflare-workers.md).

## Example

<!-- docs:code context
import { applicationOf, commandOf, outputOf } from "@afora/core";
import { hono } from "@afora/hono";
const Api = commandOf({ name: "Api", useCases: {} });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono({ requestId: true })] });
const App = applicationOf({ name: "app", commands: { Api }, outputs: { Http } });
-->
```ts
import { workerOf } from "@afora/workers";

// Module scope: built once per isolate.
export default workerOf(App.outputs.Http.build(), { start: App });
```

The worker needs the `nodejs_compat` flag and a `compatibility_date` of `2025-04-01` or later: with both, the platform puts the string bindings of `env` in `process.env`, where [`environmentOf`](../../docs/environments.md) reads them. The whole setup, `wrangler.jsonc` included, is in [Running on Cloudflare Workers](../../docs/recipes/cloudflare-workers.md).

## The start

With `start` (the application), `start.start()` runs before the first request, and requests that arrive meanwhile wait for the same attempt.

- **When it fails,** each waiting request gets a 500 `application/problem+json` that names, at most, the variables of the environment that are missing or rejected, in `variables`; the app is not called. `console.error` gets one line with the name of the error and those names, never a value or a message. The next request tries again; an environment that had loaded is not read again.
- **When it does not end in time** (`startTimeoutMs`, 30 000 by default), the request gets the 500 without `variables`. The attempt is not abandoned, and a second one is not made: later requests wait for it, and succeed if it ends. An isolate whose start never ends keeps failing until it is evicted, so give the calls of a provider their own timeout.
- **Once started,** a later `env` is not read again by the environments or the providers. The app still gets the `env` of each request.

## Bindings and `waitUntil`

In a [service](../../docs/use-cases.md#services) factory, `workerBindingsOf(scope.native)` gives the `{ request, env, ctx }` of the request being answered, so a binding (a KV namespace, an R2 bucket, a D1 database) is read from `env`, and work is deferred with `ctx.waitUntil`. It finds them with Hono, also after a middleware replaced the request, with [Elysia](#with-elysia) and with a sink whose native request is the `Request`. It gives `undefined` outside such a worker, as for a call made in process. `Env` is the type you give it, not checked.

<!-- docs:code context
import { workerBindingsOf } from "@afora/workers";
-->
```ts
interface Env {
	readonly GREETINGS: {
		get(key: string): Promise<string | null>;
		put(key: string, value: string): Promise<void>;
	};
}

// In `applicationOf({ services: { greetings } })`.
const greetings = (scope: { readonly native?: unknown }) => {
	const worker = workerBindingsOf<Env>(scope.native);
	return {
		greet: async (name: string) => {
			worker?.ctx.waitUntil(worker.env.GREETINGS.put(`last:${name}`, name));
			return (await worker?.env.GREETINGS.get(name)) ?? null;
		},
	};
};
```

## With Elysia

Elysia builds functions from strings, which Workers refuses while it answers a request: with `elysia()` alone, every request is a 500. Give the sink an app that builds them while the worker loads, and set a `compatibility_date` of `2025-06-01` or later, from which the platform allows that:

<!-- docs:code context
import { commandOf, outputOf } from "@afora/core";
const Api = commandOf({ name: "Api", useCases: {} });
-->
```ts
import { elysia } from "@afora/elysia";
import { Elysia } from "elysia";

const Http = outputOf({
	name: "Http",
	commands: [Api],
	pipe: [elysia({}, { app: new Elysia({ precompile: true }) })],
});
```

With an `app` of your own, the sink does not add its `onError`: a path no operation serves gets the 404 of Elysia in place of that of afora, and an error Elysia itself raises is answered its way. The errors of an operation are the same problem documents. Add an `onError` to the app for the rest.
