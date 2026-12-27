# Cache

`@afora/cache` is the contract of a cache. A use case reads and writes it through one interface, `CacheService`, and what is behind it (memory in tests and in one process, Redis for several) can change without touching the use case. The package is **experimental**: its options and behavior may change in any release.

```bash
bun add @afora/core @afora/cache
# or: npm install @afora/core @afora/cache
```

| Entry                  | What it has                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `@afora/cache`         | `CacheService`, the service `Cache`, `memoryCache`, `cacheOf`, the exceptions.              |
| `@afora/cache/std`     | `redisCache`, and the catalog builders `memoryCacheService` and `redisCacheService`.        |
| `@afora/cache/testing` | `cacheContract`, the contract test kit.                                                    |

`@afora/core` and `typebox` are peer dependencies. The package imports no Redis driver and no module of a given runtime, so it loads on Bun, Node >= 22, browsers and Workers.

## The contract

| Method                              | What it does                                                        |
| ----------------------------------- | ------------------------------------------------------------------- |
| `get(key)`                          | The value, or `undefined` on a miss. A stored `null` comes as `null`. |
| `set(key, value, { ttl })`          | Stores the value for `ttl` seconds, replacing what was there.       |
| `delete(key)`                       | Removes the entry; nothing happens when there is none.              |
| `has(key)`                          | Whether there is an entry.                                          |
| `remember(key, { ttl }, produce)`   | The value, or what `produce` gives, stored.                         |

`Cache` is `serviceOf<CacheService>("cache")`: a use case declares it among its `dependencies`, and the application gives a cache in `services.cache` (see [Services](use-cases.md#services)).

- **`ttl` is required:** a whole number of seconds, 1 or more. No entry is kept forever. On Redis, the value and its expiry are set by one command, and Redis removes the key.
- **Values are JSON.** What would not come back as it went in is refused with `InvalidCacheValue` and nothing is stored: `undefined` (alone or inside), a `Date`, a `Map`, a `Set`, an instance of a class, `NaN`, `Infinity`, `-0`, a function, a `bigint`, a cycle, more than 100 levels. A key `__proto__` comes back as data and changes no prototype. The type of `get<Value>` is your claim: what the store holds is not checked against it.
- **Keys** have at most 512 bytes and no control character or unpaired surrogate; another is refused with `InvalidCacheKey` before anything is sent.
- **Errors** say the operation and a short code (`CacheTransportFailed`), never a key, a value or a token. Neither do the logs.

A cached value is stored as given. A record masks its sensitive fields in `toJSON`, so cache the result of a use case, not a record's secrets.

## A key says who the answer is for

The cache knows nothing about the caller or the tenant. An answer that depends on who asks has them in its key, or one caller reads what was computed for another:

```ts
import type { CacheService } from "@afora/cache";

declare function ordersOf(tenant: string, user: string): Promise<string[]>;

export const myOrders = (cache: CacheService, tenant: string, user: string) =>
	cache.remember(
		`orders:${JSON.stringify([tenant, user])}`,
		{ ttl: 60 },
		() => ordersOf(tenant, user),
	);
```

`JSON.stringify` keeps the parts apart: joined with a `:` alone, a part that holds a `:` could make the key of another pair.

The option `prefix` of each cache is put before every key, with a `:`, so two applications or environments on one Redis do not meet. A prefix is letters, digits, `.`, `_` and `-`, so no key leaves it. A cache without a prefix can write any key, those of the prefixed ones included.

## `remember`

- The calls for one key that run at the same time in one process share one read and one `produce`, and each gets its own copy of the value. The `ttl` and the `produce` of the call that came first are the ones used. A `produce` must not call `remember` of its own key: it would wait for itself. **Make the cache once** and give it to the application: the calls in flight belong to it. Two processes may each call `produce`.
- A `produce` that throws stores nothing and rejects all who wait; the next call tries again. An `undefined` or non-JSON result is refused as in `set`.
- A `delete` or a `set` of the key while `produce` runs wins: the value produced is given to who waited for it and is not stored. This holds within one process; a `delete` made by another process does not stop it, and the `ttl` bounds how long the older value stays.
- With **`failOpen`** (on by default), a read that fails calls `produce`, and a write that fails still gives the value: a cache that is down does not take the application down. Each is logged as `cache.failed_open`, with the operation and the code, to the logger of the cache (`cache.withLogger(scope.logger)`, which the catalog builders do). With `failOpen: false`, both throw `CacheTransportFailed`. `get`, `set`, `delete` and `has` always throw.

While the cache is down, every call that misses runs `produce`: the source behind it takes the whole load.

## Memory

`memoryCache({ maxEntries, prefix, failOpen, logger })` keeps up to `maxEntries` entries (10,000 by default) in the process; past it, the one written longest ago leaves. Nothing is shared between processes. Expiry follows the clock of the runtime, so `configure({ clock: manualClock() })` of `@afora/core/testing` moves it in a test.

## Redis

Over HTTP, for Upstash and other services of its REST shape (one `POST` per command, so it works on Workers):

```ts
import { redisCache } from "@afora/cache/std";

declare const env: { url: string; token: string };

export const cache = redisCache({
	url: env.url, // https; http only on loopback, or with insecure: true
	token: env.token,
	prefix: "shop",
});
```

Over a client the application already has, give one function that sends a command:

```ts
import { redisCache } from "@afora/cache/std";

// Bun: new RedisClient(url)
declare const redis: { send(name: string, args: string[]): Promise<unknown> };

export const cache = redisCache({
	client: { command: ([name = "", ...args]) => redis.send(name, args) },
});
```

With ioredis it is `([name, ...args]) => redis.call(name, ...args)`; with node-redis, `(args) => redis.sendCommand(args)`.

A command that takes longer than `timeoutMs` (2000 by default) failed. A write that timed out may still reach the server later.

The HTTP form is tested against a local server that speaks the REST shape of Upstash and forwards to Redis, not against Upstash itself.

## In `afora.json`

The catalog of the package (`--services @afora/cache/std`) has `memoryCache` and `redisCache`, the second reading `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. A `service` step calls `get`, `set`, `delete` and `has`; `remember` takes a function, so it is for code you write.

```json afora:services
{
	"cache": {
		"use": "redisCache",
		"options": { "prefix": "shop" }
	}
}
```

## The contract test kit

A cache of your own, made with `cacheOf(backend)` or written whole, runs the same cases as the ones here:

```ts
import { describe, expect, it } from "bun:test";
import { memoryCache } from "@afora/cache";
import { cacheContract } from "@afora/cache/testing";

cacheContract({ describe, it, expect }, () => memoryCache());
```

The expiry case waits about two seconds. A cache that follows a controlled clock gives `advance` in place of the factory alone: `{ create, advance: (seconds) => clock.advance({ seconds }) }`.
