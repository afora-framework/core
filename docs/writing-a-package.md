# Writing a package for afora

A package for afora is code someone else installs and gives to an application: a repository provider, an HTTP sink, a stage, an event policy, a plugin, a property, a service or a formula. This page says which kind you are writing, which builder makes it, which entry to import from, which kit checks it, how an `afora.json` names it and what to call it. It links to the pages that explain each builder instead of repeating them. The rules a package keeps are in [VERSIONING.md](../VERSIONING.md#packages-built-on-afora).

To start one, `afora new package <name> --kind provider|sink|service|property|formula` writes a package that follows this page: the peers and their range, the keywords, the `"afora"` field, a `tsconfig.json` that builds with `tsc`, and a test that runs the kit of its kind and passes before you write any logic ([Command line](cli.md#afora-new-package)).

## The kinds

| Kind | What it adds | Builder | Imports from | Kit | Catalog key |
| ---- | ------------ | ------- | ------------ | --- | ----------- |
| Repository provider | A store for repositories ([Repositories](repositories.md), [recipe](recipes/custom-provider.md)) | `providerOf` | `@afora/core` (stable); the type `IRepositoryProvider` from `@afora/core/adapters` | `providerContract` | `providers` |
| HTTP provider (sink) | A server for outputs ([Writing a provider](providers.md#writing-a-provider)) | `sinkOf`, `compileRoutes` | `@afora/core/adapters` | `httpProviderContract` | `stages`, with `"kind": "sink"` |
| Stage | A transform of the operations of an output ([Outputs](outputs.md), [recipe](recipes/custom-sink-or-stage.md)) | `transformOf`, `stageCatalogOf` | `transformOf` from `@afora/core`, `stageCatalogOf` from `@afora/core/adapters` | none | `stages` |
| Event policy | What happens to the events of a command ([Event policies](commands.md#event-policies)) | `eventPolicyOf`, `eventPolicyCatalogOf` | `eventPolicyOf` from `@afora/core`, `eventPolicyCatalogOf` from `@afora/core/adapters` | `memoryPublisher`, to test with | `policies` |
| Record plugin | Keys and behavior that records and entities share ([Plugins](records.md#plugins)) | `recordPluginOf`, `recordPluginCatalogOf` | `@afora/core` | none | none |
| Use case plugin | A use case made for a repository ([Plugins](use-cases.md#plugins)) | `useCasePluginOf`, `useCaseCatalogOf` | `@afora/core` | `useCasePluginContract` | none |
| Blueprint plugin | Fields of the `ctx` of `blueprintOf` ([Blueprints](blueprints.md)) | `blueprintPluginOf` | `@afora/core` | none | none |
| Property | A value with its own rules ([recipe](recipes/custom-property.md)) | `propertyOf` | `@afora/core` | `propertyContract` | none |
| Service | A client of a system outside the application ([Services](use-cases.md#services)) | `serviceOf`, `remoteServiceOf` | `@afora/core` | `serviceContract` | `services` |
| Formula, experimental | Keys, methods, use cases and routes an entity gets by naming it ([Formulas](formulas.md)) | `formulaOf`, `formulaCatalogOf` | `@afora/core/experimental` | `formulaContract` | `formulas` |
| Vector store, experimental | Keeps the vectors of an index ([Retrieval](rag.md)) | none | `VectorStore` from `@afora/rag/experimental`; the kit from `@afora/rag/testing` | `vectorStoreContract` | none |
| Embedder, experimental | Turns texts into vectors ([Retrieval](rag.md)) | none | `Embedder` from `@afora/rag/experimental`; the kit from `@afora/rag/testing` | `embedderContract` | none |

- **Kits** are exported by `@afora/core/testing`, those of a vector store and an embedder by `@afora/rag/testing`. They take the functions of your test runner (`{ describe, it, expect }`), so `bun:test`, vitest and jest fit ([Testing](testing.md)). All but one take them first: `httpProviderContract(name, settings, runner)` takes them last.
- **A kit gains cases in a minor release**, listed in the CHANGELOG, so run it in CI and not only once.
- **No catalog key** means the package is code only: the application imports it. A spec reaches `providers`, `stages`, `policies`, `services` and `formulas` by name, through the catalog ([afora.json](afora-json.md#catalogs-providers-stages-event-policies-and-services)).
- **The tiers** are in [API tiers](api-tiers.md#deciding-a-tier): what a package imports is stable, adapters or testing, all inside the contract, except for a formula: `/experimental` may change in any release, so its package accepts one minor of the core.

`bun run test:packages` checks that every builder and kit named in this table is exported from the entry it says.

## A worked package

`afora-provider-audit` is a repository provider that tells you what was written. To stay short it keeps the rows in memory with `inMemoryProvider()` and calls `onWrite` after each write (`insert`, `update`, `remove` and `increment`, also those inside a `transaction`, whose callback gets a provider of its own, which the package wraps too); a real provider turns each method into a query of its store. The shape is the one a real package has: a factory with JSON options, built by `providerOf`, and code (the hook) apart from them.

<!-- docs:code tested: examples/interop/writing-a-package/audit-provider.ts -->
```ts
import { inMemoryProvider, providerOf } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";

/** One write that went through the provider. */
export interface Write {
	readonly op: "insert" | "update" | "remove" | "increment";
	readonly repository: string;
}

/** What the package takes besides its JSON options: code, so it is not part of the spec. */
export interface AuditHooks {
	readonly onWrite?: (write: Write) => void;
}

/**
 * `auditProvider` is the export the `"afora"` field of the package names.
 * `providerOf` gives the provider a name and JSON options, so `app.describe()`
 * says `{ kind: "provider", name: "audit" }` instead of `{ kind: "opaque" }`.
 */
export function auditProvider(
	options: { readonly label?: string } = {},
	hooks: AuditHooks = {},
) {
	return providerOf({
		name: "audit",
		options,
		create: (): IRepositoryProvider => {
			// A real provider turns each method into a query of its store; this one
			// keeps the rows in memory and tells `onWrite` what was written. A write
			// is `insert`, `update`, `remove` and `increment`, also inside a
			// transaction, whose callback gets a provider of its own.
			const heard = (op: Write["op"], context: { readonly name: string }) =>
				hooks.onWrite?.({ op, repository: context.name });
			const audited = (store: IRepositoryProvider): IRepositoryProvider => ({
				...store, // reads, count, capabilities, close
				insert: async (context, data) => {
					const given = await store.insert(context, data);
					heard("insert", context);
					return given;
				},
				update: async (context, data, updateOptions) => {
					await store.update(context, data, updateOptions);
					heard("update", context);
				},
				remove: async (context, id) => {
					await store.remove(context, id);
					heard("remove", context);
				},
				increment:
					store.increment &&
					((context, id, deltas, incrementOptions) =>
						store
							.increment?.(context, id, deltas, incrementOptions)
							.then((row) => {
								heard("increment", context);
								return row;
							}) as Promise<never>),
				transaction:
					store.transaction &&
					((run) =>
						store.transaction?.((scoped) =>
							run(audited(scoped)),
						) as Promise<never>),
			});
			return audited(inMemoryProvider());
		},
	});
}
```

`providerOf` is what makes `app.describe()` say `{ kind: "provider", name: "audit" }` and not `{ kind: "opaque" }`, and what lets extraction write the provider back to an `afora.json`. The hook is not part of the options: `providerOf` keeps the options as JSON, which is what `app.describe()` and an `afora.json` carry, and a function is code.

Its tests run the contract of its kind and then what is its own:

<!-- docs:code tested: examples/interop/writing-a-package/audit-provider.test.ts -->
```ts
providerContract({ describe, it, expect }, () => auditProvider());
```

`providerContract` takes a factory of fresh providers and checks inserts, queries, unique keys and soft deletion, and the groups that depend on a capability only when the provider advertises it in `capabilities` (or the options say so): cursors (`keyset`), indexes, transactions, versions, `increment` (`atomic`), expiry and ids the store assigns. The file runs with `bun run test:interop`, so the page cannot drift from the code.

The `package.json` of the package has the peers, a range, the keywords and the `"afora"` field, which names the export for a catalog:

```json
{
	"name": "afora-provider-audit",
	"keywords": ["afora", "afora-provider", "repository", "provider"],
	"type": "module",
	"peerDependencies": {
		"@afora/core": "^27.1.0",
		"typebox": "^1"
	},
	"devDependencies": {
		"@afora/core": "27.1.0",
		"typebox": "^1.4.7"
	},
	"afora": {
		"providers": [{ "name": "audit", "export": "auditProvider" }]
	}
}
```

A project that lists the package in its `dependencies` can then write `"provider": { "use": "audit" }` in its `afora.json`: `afora check` reads the field as JSON, and `generate` writes an import of `afora-provider-audit`. See [Catalogs](cli.md#catalogs).

## A package of formulas

A package exports its formulas in one catalog, made by `formulaCatalogOf`, and an application picks them from its `context`. `afora new package afora-formula-review --kind formula` writes one that works:

```ts
import { formulaCatalogOf, formulaOf, formulaOption } from "@afora/core/experimental";

export const ReviewFormulas = formulaCatalogOf(
	formulaOf("ranked", {
		version: "1.0.0",
		description: "An index by a text of the entity.",
		options: { by: { type: "key", kinds: ["text"] } },
		indexes: { byRank: { where: [formulaOption("by")] } },
	}),
);
```

**What the package says of itself.** Codegen and the MCP server never run a package, so its `package.json` holds each formula whole, as data: its version, options and requirements, the fields of its record plugins, and the use cases, routes and indexes it gives. You do not write it. `formulaEntriesOf` makes it from the code, and the `catalog` script of a scaffolded package puts it in the `"afora"` field:

```json
{
	"afora": {
		"formulas": [
			{
				"name": "ranked",
				"export": "ReviewFormulas",
				"version": "1.0.0",
				"description": "An index by a text of the entity.",
				"options": { "by": { "type": "key", "kinds": ["text"] } },
				"gives": {
					"indexes": { "byRank": { "where": [{ "$option": "by" }] } }
				}
			}
		]
	}
}
```

`export` is the name of the catalog. Run the script after each change to a formula; the kit fails when the two differ, and says where.

**What the package exports.** Besides the catalog, export the class of each record plugin and each plugin, as the scaffolded package does. The declaration files of the package name them, and `tsc` refuses a class with no name.

**What must be data.** `formulaEntriesOf` throws `InvalidFormula` for what an `afora.json` could not hold:

- `give`, since it is code. `formulaOption("by")` puts the value of an option in a part instead: alone, for one key, or in a list, where an option of type `"keys"` gives all of them. A part, or a key of it, whose option was left out is left out too.
- An option of a use case or an operation that is not JSON, such as a `before` function.
- A field of a record plugin that holds a record, an entity or a variant.
- A formula, a record plugin or a use case plugin with the name of a standard one.

The methods of a record plugin, its `derive` functions, the events, the views and the code of the use case plugins stay code. The data only names them: each event by when it is raised, as `"events": { "onCreate": ["requested"] }`. To read those names, `formulaEntriesOf` makes the events for an entity with only what the formula applies and requires, so `requires` names every key they take, and their names are the same for every entity.

**What a project may replace.** An application can put a use case of its own [in the place of one of yours](formulas.md#replacing-a-part). When a guarantee of the formula rests on a part, name it in `keeps` with the reason, `keeps: { review: "it records who reviewed" }`: a replacement is then refused, and the application reads why. A reason that begins to protect a part is a major version, since it can break an application that replaced it.

**What a project checks.** The data is of the package, not of the project that installs it, so it is refused as `invalid_formula_catalog` when it cannot be trusted as it is:

- Every name in it is an identifier: keys, plugins, options, parts and events.
- The `module` of a formula is the package itself, or a path in it.
- Two formulas of a catalog that bring one plugin describe it the same.

The access that `afora add` shows for each operation is written in the generated code, so that one runs whatever the code of the package says. The rest of a package is code: read it as you would any dependency.

**The kit** takes the catalog, the `formulas` of the `package.json`, and an entity that fits each formula:

<!-- docs:code skip: the call alone; the scaffolded package has it whole, with its imports -->
```ts
formulaContract({ describe, it, expect }, ReviewFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		ranked: {
			entity: (formulas) =>
				entityOf(
					blueprintOf((ctx) => ({ title: ctx.text })),
					{ name: "Post", formulas },
				),
			options: { by: "title" },
		},
	},
});
```

It checks that the `package.json` says what the code says; that each formula applies to its entity, and is refused by one without what it requires and beside a formula that gives the same; that `resourceOf` serves its use cases with the name, the route and the access they are given, none with the name of a standard operation; that the events are those the data names; and that its options survive JSON. What a use case does with real input stays a test of yours. Pass the data of the last release in `previous` and the kit also compares the two: a change that breaks an application takes a major version, any other a minor or a patch, and a key that is gone or renamed needs its `drops` or `renamedFrom`. `rows` of a case are rows as earlier versions stored them, and each must be read. See [Versions](formulas.md#versions).

A formula that requires `tenant` needs the `repository` of its case, one with a `scope`.

## The rules

[Packages built on afora](../VERSIONING.md#packages-built-on-afora) has them in full. In short:

- `@afora/core` and `typebox` are peers, never dependencies, with a range such as `^27.1.0`; a second copy of the core does not recognize the first one's blueprints, records or providers.
- Import only `@afora/core`, `/client`, `/adapters` and `/testing`; `/experimental` only with a range held to one minor; nothing under `dist/`.
- Handle what a minor can add: a new optional method, a new issue `code`, a new exception class or layer. Keep a fallback.
- Declare exceptions with `exceptionOf` in an existing layer (`ExceptionLayers.Service` for a client of an outside system), never a layer of your own.
- Do not use a key of `RESERVED_RECORD_KEYS` or `RESERVED_ENTITY_KEYS`, nor a built-in catalog name (`inMemory`, `select`, `openapi`, `publishEvents`, `outboxEvents`).
- Do not import a Node or Bun API at load if the package says it runs on Workers or in a browser.
- Run the kit of your kind against the lowest core you accept and against `@afora/core@next`.

## What your adapter supports

`check --target <name>` can answer for your adapter too. Run the kit through `recordedRunner` of `@afora/core/testing` (experimental), write its report with a `name` and a `source` (what was run, such as your version), and name the file in the `"afora"` field. A row counts only when the report has every case of it, so run the whole kit, without a filter:

<!-- docs:code skip: needs your provider -->
```ts
import { writeFileSync } from "node:fs";
import { providerContract, recordedRunner } from "@afora/core/testing";
import { afterAll, describe, expect, it } from "bun:test";

const recorded = recordedRunner({ describe, it, expect });
providerContract(recorded.runner, () => myProvider());
afterAll(() => {
	const report = { name: "mystore", source: "1.0.0", ...recorded.report() };
	writeFileSync("support.json", JSON.stringify(report));
});
```

```json
{ "afora": { "support": "./support.json" } }
```

Put `support.json` in the `files` of your package. An application that depends on it can then run `afora check --target mystore`, and the message names your package: it is your word, which afora does not check. A case with no assertion counts as not offered. A report with the name of an adapter of afora, or with a case or a state afora does not know, is refused.

## Naming

`@afora/*` is the scope of this repository. A community package is `afora-<kind>-<name>` (`afora-provider-mongodb`, `afora-sink-koa`) or `@<scope>/afora-<name>`. The names inside the package's catalog are short and in lower camel case, as `drizzle`, `hono` and `inMemory` are.

## Being found

Give the package the keyword `afora` and one keyword of its kind:

| Keyword | For |
| ------- | --- |
| `afora-provider` | A repository provider |
| `afora-sink` | A sink for outputs, such as an HTTP server |
| `afora-stage` | A transform of operations |
| `afora-plugin` | A record, use case or blueprint plugin, a property or an event policy |
| `afora-service` | A service |
| `afora-formula` | A catalog of formulas |

The keyword `afora-tool` is reserved for the tools of this repository that use afora without extending it (`@afora/cli`, `@afora/codegen`, `@afora/mvc`, `@afora/otel`); a community package takes one of the six above.

A search for `keywords:afora-provider` on npm then lists providers. The packages of this repository carry the keyword `afora` and their kind too, so the search shows them beside community ones. `bun run test:packages` checks it for each package under `packages/`. The keyword is the whole mechanism for now: there is no registry and no listing on the site.

The tests of a listed package also run against the next core before it is released: [the ecosystem check](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check).

## What afora does not run for you

- **A package is code the application imports and runs with the application's rights.** afora does not sandbox it, review it or check its provenance. Read what you install.
- **The catalog is read as JSON.** `afora check` and the MCP server read the `"afora"` field of a package without importing it, so installing a package does not make them run its code. `generate` writes an import of its module, and the application runs it.
- **The kit is yours to run.** Nothing runs `providerContract` or the others for a package that does not call them, and nothing checks that a package keeps the rules above.
- **Nothing lists or ranks packages**, and nothing checks that the keywords are honest.
