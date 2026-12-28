# Feature flags

A flag is a value an application reads per call and changes without a deploy, to turn a feature on for some of your callers or to keep a setting per tenant. It has a name, a field its value must pass, and a default. Rules, kept as data, give other values to some callers. **Experimental**: import from `@afora/core/experimental`.

```typescript
import {
	applicationOf,
	BooleanProperty,
	blueprintOf,
	useCaseOf,
} from "@afora/core";
import { flagOf, inMemoryFlags } from "@afora/core/experimental";

const NewCheckout = flagOf({
	name: "newCheckout",
	field: BooleanProperty,
	default: false,
	visible: true,
});

class Checkout extends useCaseOf({
	name: "Checkout",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ next: ctx.boolean })),
	flags: [NewCheckout],
}) {
	async execute() {
		return { next: this.flags.newCheckout };
	}
}

const rules = inMemoryFlags();
await rules.save(NewCheckout, { rules: [{ percent: 10, value: true }] });

export const App = applicationOf({
	name: "shop",
	flags: { newCheckout: NewCheckout },
	flagProvider: rules,
	useCases: { Checkout },
});
```

## Declaring

`flagOf({ name, field, default, visible? })` takes a property, a blueprint, a list or a record as the `field` (or `blueprint`, the same), so a setting per tenant is a flag too. The default has to pass it, and is `undefined` only for an optional field. `visible`, `false` by default, says whether a client may be told of the flag; a visible flag cannot hold a sensitive value. A bad declaration throws `InvalidFlagDeclaration`.

An application lists its flags in `flags`, by name, and inherits those of the applications it extends. `flagProvider` says where the rules are read; without one, every flag has its default.

## Reading

A use case lists the flags it reads in `flags`. `this.flags.<name>` has the value, typed by the field, and a step reads `$flags.<name>`. Each flag is read once per call, so every use case the call runs sees the same value.

## Rules

A rule set is `{ salt?, rules }`. The first rule that matches gives the value; else the default holds.

```json
{
	"rules": [
		{ "when": { "scopes": ["staff"] }, "value": true },
		{ "when": { "tenants": ["acme"], "claims": { "plan": "pro" } }, "percent": 25, "value": true }
	]
}
```

- `when` takes `subjects`, `scopes`, `tenants` and `claims`. Every condition given must hold; within one, any of its values is enough.
- `percent`, 0 to 100 with at most two decimals, takes that share of the subjects. A subject stays in or out as long as the name of the flag and the `salt` do not change, and raising the percent only adds subjects. A call with no subject never matches it.
- Every value passes the field of the flag. `ruleSetOf(flag).safeParse(rules)` checks a rule set, and never throws.

## Providers

A `FlagProvider` has one method, `rulesOf(name, { tenant })`. The rules saved for a tenant replace those of every tenant; they are not merged with them.

- `inMemoryFlags()` keeps them in memory: tests, and one process that sets its own.
- `repositoryFlags(repository, { cacheFor })` keeps them in a repository whose entity has a unique text `key` and a JSON `rules`, with `findMany`, `create` and `update`. What is read is kept for `cacheFor`, 30 seconds by default.

An application that registers the repository given to `repositoryFlags` reads it through a provider of its own, bound to its data and with its own cache. Save its rules with that repository, `repositoryFlags(app.repositories.<Name>).save(...)`: the one you gave is left as it was.

Both are a `FlagStore`: `save(flag, rules, { tenant })` refuses rules that do not pass the flag with `InvalidFlagRules` (400). `flagProviderContract` of `@afora/core/testing` checks a provider of your own.

When a provider fails, `this.flags` gives the default and one warning is logged. Saved rules that cannot be read (`null`, of another shape, or that no longer pass their flag) give the default too; no rules at all is `undefined`. In `access` both refuse the call instead, see below. A provider that never answers is not timed out: put the timeout in it.

## A flag that opens an operation

`access: { flag: "newCheckout" }` lets a call through only while the boolean flag is `true` for the caller. It is asked after authentication and scopes, together with the rest of the access, and works with `public: true`.

- The refusal is the same 403 as any other: the client is not told a flag exists.
- A provider that fails, or saved rules that cannot be read, refuse the call with `FlagUnavailable` (503), whatever the default. Without rules, the default holds.
- It holds on HTTP, WebSocket, MCP and `operationToolsOf`. A live query is refused the next time it runs after the flag goes off. Calls made in the process, and subscriptions, skip it as they skip scopes. That includes a use case run as a dependency of another: only the `access` of the operation that was called is asked, so declare the flag there too. This holds for [`retrieverOf`](rag.md#security-of-the-retriever) as well, which checks the caller and the scopes itself but not the flag. An output of stages that streams refuses to be built with it.
- A job and a schedule have no principal, so only rules without `subjects`, `scopes`, `claims` or `percent` can open it for them. A job whose flag is off fails and is retried.
- A `public: true` operation over HTTP, WebSocket or MCP has no principal, whoever calls, so those rules never open it. [`/flags`](#the-client) does authenticate, so its value may differ from what the operation decides.

`accessChangesOf` counts losing a flag requirement as weaker and gaining one as stricter.

## The client

When an application has visible flags, an HTTP output serves their values at `GET <contracts path>/flags`, evaluated for who asks, as `{ "<name>": value }`, with `Cache-Control: private, no-store`. The served contract describes it as the use case `Flags`, so a client generated from it has `Flags` as any other operation; a contract of your own with that route does the same with `clientOf`. A value there is for the authenticated caller: a `public: true` operation behind the same flag sees no principal and may answer 403 to who reads `true`.

The name `Flags` is taken while a flag is visible: an output that serves a use case of yours called `Flags` beside them is refused when it is built.

A flag that is not visible appears nowhere a client reads: not in the contract, the OpenAPI document, the values or an error.

The tenant of that request comes only from the claims of the caller, when the operations with a tenant fill it from the same one with `access.context`. A tenant chosen by a header is not taken. The path is mounted by the Hono, Express, Fastify and Elysia sinks.

## In an afora.json

```json
{
	"flags": {
		"newCheckout": { "field": "boolean", "default": false, "visible": true }
	},
	"useCases": {
		"Checkout": {
			"input": { "fields": {} },
			"response": { "fields": { "next": "boolean" } },
			"access": { "public": true, "flag": "newCheckout" },
			"flags": ["newCheckout"],
			"implementation": { "steps": [{ "return": { "next": "$flags.newCheckout" } }] }
		}
	}
}
```

`field` is a field as anywhere in the spec. The application reads its rules from a `flagProvider` given in code; the spec has no key for it. `validateSpec` tells an unknown flag (`unknown_flag`), an `access.flag` that is not boolean (`invalid_access`) and a bad declaration (`invalid_flag`). A default is checked by the type and the shape of its field; a format or a length is checked when the application is declared. An optional field takes a flag with no `default`. A spec may read a flag of one it extends.
