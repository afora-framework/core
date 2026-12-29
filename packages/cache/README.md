# @afora/cache

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

A cache for [afora](https://github.com/afora-framework/core#readme), to keep an answer that is slow to get and read it again: one contract, `CacheService`, with a memory version, Redis over `fetch` or over the client you already have, and a contract test kit. Values are JSON and every entry expires. **Experimental.**

```bash
bun add @afora/core @afora/cache
# or: npm install @afora/core @afora/cache
```

```ts
import { applicationOf, blueprintOf, useCaseOf } from "@afora/core";
import { Cache, memoryCache } from "@afora/cache";

class GetRate extends useCaseOf({
	name: "GetRate",
	blueprint: blueprintOf((ctx) => ({ currency: ctx.string })),
	response: blueprintOf((ctx) => ({ rate: ctx.number })),
	dependencies: { cache: Cache },
}) {
	override async execute({ cache = this.dependencies.cache } = {}) {
		const rate = await cache.remember(
			`rate:${this.input.currency}`,
			{ ttl: 300 },
			// called once for the requests that miss at the same time
			async () => 5.4,
		);
		return { rate };
	}
}

// Made once for the process, not once per call.
const cache = memoryCache();
const App = applicationOf({
	name: "rates",
	useCases: { GetRate },
	services: { cache: (scope) => cache.withLogger(scope.logger) },
});

await new App.useCases.GetRate({ currency: "BRL" }).execute();
```

The contract, the keys, `remember` and the two Redis forms are in [docs/cache.md](../../docs/cache.md).
