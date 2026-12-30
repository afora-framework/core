# A custom provider

Your data lives somewhere afora has no provider for, or you want to wrap one, to count, cache or log what the repositories ask of it.

```ts
import { inMemoryProvider, providerOf } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";

// A provider is an object with six methods. This one wraps another and counts
// the calls; a real one would turn each method into a query of its store.
export function countingProvider(
	inner: IRepositoryProvider = inMemoryProvider(),
) {
	const calls: Record<string, number> = {};
	const seen =
		<Args extends unknown[], Result>(
			name: string,
			run: (...args: Args) => Result,
		) =>
		(...args: Args): Result => {
			calls[name] = (calls[name] ?? 0) + 1;
			return run(...args);
		};
	const provider = providerOf({
		name: "counting",
		options: {},
		create: (): IRepositoryProvider => ({
			...inner, // capabilities, increment, transaction, close: as the store has them
			findOne: seen("findOne", (...args) => inner.findOne(...args)),
			findMany: seen("findMany", (...args) => inner.findMany(...args)),
			insert: seen("insert", (...args) => inner.insert(...args)),
			update: seen("update", (...args) => inner.update(...args)),
			remove: seen("remove", (...args) => inner.remove(...args)),
			count: seen("count", (...args) => inner.count(...args)),
		}),
	});
	return { provider, calls };
}
```

A provider is an object with `findOne`, `findMany`, `insert`, `update`, `remove` and `count`, each called with the `context` of the repository (its entity, `unique` keys, name) and the query; `capabilities` says what else it does (`transactions`, `keyset`, `indexes`, `versioning`, `atomic`, `patch`, `expiry`). `providerOf` gives it a name and JSON options, so the application can describe it.

This one delegates to `inMemoryProvider()`. A real provider turns each method into a query of its store, throws `RepositoryUniqueViolation` for a unique key already held and `RepositoryEntityNotFound` for an unknown id on `update` and `remove`, and keeps one table per `recordNameOf(context.entity)`. To check it, run `providerContract` of `@afora/core/testing` against it, as `recipes.test.ts` does for this one.

## Tables made before a key

Experimental. This is for a provider that keeps one column for each key and brings tables up to date in `migrate`.

- **`Symbol.for("afora.addedKeys")`** on an entity of afora is the list of the optional keys it got after a table could have been made for it (`["trace"]` on `Delivery`). No application has a lock of the earlier shape, so no plan adds them: `migrate` adds the nullable column of each one the table lacks, with or without a lock, and takes a column another process added meanwhile as done.
- **`Symbol.for("afora.missingColumns")`** on the provider, optional, is `(context) => Promise<{ table, columns }>`, the columns of those keys that the table lacks. `app.migrate` calls it in `check`, and reports them in `notes` instead of reading rows that cannot be read.

## The query rules

A store that cannot filter, order or page by itself (a key-value store, a file, a cache) still has to answer `findMany`, `findOne` and `count` as `inMemoryProvider` does, and `providerContract` fails a provider that does not. `@afora/core/adapters` exports the rules `inMemoryProvider` applies, so a provider reads the rows it can reach and leaves the rest to them:

- `selectRows(rows, query, expiry?, entity?)` gives the rows of a `ProviderQuery` after `where`, `orderBy`, `after`, `offset` and `limit`, with deleted and expired rows left out unless the query asks for them. `expiry` is `context.expiry?.key`, and `entity` is `context.entity`: with it, the `where` may hold a [range](../repositories.md#ranges).
- `rowMatcherOf(context, query)` gives a function that tells whether one row is a row of the query; it is what `count` needs, since a count takes no order or page. `matchesQuery(data, query, expiry?, now?)` does it for a `where` of equality and `in` only.
- `parseWhere(entity, where)` gives the conditions of a `where` by key, `all`, each `{ kind: "equal", value }`, `{ kind: "in", values }`, `{ kind: "range", lower?, upper? }`, `{ kind: "text", match, value, exact }` or `{ kind: "nothing" }`, for a provider that writes them in the language of its store. `orderKindOf(entity, key)` tells how the values of a key are ordered, `"number"`, `"text"`, `"date"` or `"date-time"`, and gives `undefined` for a key that takes no range.
- `foldText(text)` gives a text as a [search](../repositories.md#text) compares it. A store that keeps it beside the value writes what this gives, never what the database makes of it, and `value` of a `text` condition is folded already unless it is `exact`. `prefixRangeOf(value)` is the start of a text as a range by code point. A provider that keeps folded text may have `fillText(context, { apply, pageSize })`, which `app.migrate` calls to write that of the rows that lack it, and gives how many they are.
- `aggregateRows(rows, aggregation)` gives the groups [`aggregate`](../repositories.md#aggregate) asks of a provider with `capabilities.aggregates`, from the rows that match the query. A store that adds up by itself answers `aggregate(context, query, { by, give, limit })` with `{ count, by, give }` for each group: a sum as a number, or as the text of a decimal, never a rounded float. `periodOf(value, every, offsets)`, `offsetTextOf(seconds)` and `exactSumOf(numbers)` are the parts it may need. All are experimental.
- `searchWordsOf(value, keys)` gives the words of a text for [`search`](../repositories.md#full-text-search), as one text separated by spaces, for a store that keeps them. A provider with `capabilities.search` gets `query.search`, `{ keys, words, language? }`, in `findMany` and `count`: a row matches when it holds every one of `words` in one of `keys`, and `findMany` gives the best first, ties by id. The words hold letters and digits alone, and `language` is one of `SEARCH_LANGUAGES`. `rowMatcherOf` and `selectRows` do both for the rows they are given. Experimental.
- `writeMany(context, query, write)`, with `capabilities.many`, writes every row of the query or none ([Writes over many rows](../repositories.md#writes-over-many-rows)). A store without transactions, or that cannot tell how many rows a write reached before it is kept, does not have it. Experimental.
- `sameValue(a, b)` compares two values the way `where` does (dates by time, arrays and objects by structure, independent of key order), for a provider that checks a unique key itself.
- `prepareQuery(context, input, map?, options?)` validates a query given to a repository (unknown fields, `limit`, `orderBy`) and throws `InvalidRepositoryQuery`; `map` turns each value into the one the store keeps.

```ts
import type {
	ProviderQuery,
	RepositoryContext,
	RepositoryData,
} from "@afora/core/adapters";
import { rowMatcherOf, selectRows } from "@afora/core/adapters";

// `read` is whatever the store gives for one entity: every row it holds.
declare function read(context: RepositoryContext): Promise<RepositoryData[]>;

export const rules = {
	findMany: async (context: RepositoryContext, query: ProviderQuery = {}) =>
		selectRows(
			await read(context),
			query,
			context.expiry?.key,
			context.entity,
		),

	count: async (context: RepositoryContext, query: ProviderQuery = {}) =>
		(await read(context)).filter(rowMatcherOf(context, query)).length,
};
```

With these rules a provider serves every operator of a `where`: say so with `capabilities: { operators: ["gt", "gte", "lt", "lte", "not", "or", "startsWith", "contains"] }`. One that reads the conditions itself takes them from `parseWhere(context.entity, query.where)`: every condition of `all` holds, and so does at least one of `any`, the branches of an `or`, when it is there. The repository refuses, before it calls the provider, a query with an operator that is not listed. A provider that reads a range only through an index ordered by its key, and refuses it otherwise, adds `indexedOperators: true`, so that `explain` and `scans: "reject"` agree with it.

A provider that can ask its store for less (an index, a key range) narrows the rows first and hands what is left to `selectRows`, as `@afora/dynamodb` does. The functions come from `@afora/core/adapters`; `rowMatcherOf`, `parseWhere`, `foldText` and `prefixRangeOf` are experimental, the others stable ([API tiers](../api-tiers.md)).

To publish a provider as a package, `afora new package afora-provider-<name> --kind provider` writes one around these rules, over a `Map`, with `providerContract` already passing and the `"afora"` field that lets a spec name it ([Command line](../cli.md#afora-new-package)).

More: [Repositories](../repositories.md) (the provider interface, testing a provider), [Testing](../testing.md), [API tiers](../api-tiers.md).
