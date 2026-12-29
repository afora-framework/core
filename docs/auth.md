# Access

A use case says who may call it, as data, and every output enforces it before the use case runs. What the OpenAPI document says about an operation is derived from the same declaration, so the two cannot disagree.

```ts
import { Access, blueprintOf, entityOf, useCaseOf } from "@afora/core";

const blueprint = blueprintOf((ctx) => ({ authorId: ctx.id, title: ctx.text }));
class Post extends entityOf(blueprint) {}
const response = blueprintOf(() => ({ post: Post }));

class PublishPost extends useCaseOf({
	name: "PublishPost",
	blueprint,
	response,
	context: blueprintOf((ctx) => ({ userId: ctx.id })),
	access: {
		scopes: ["posts:write"],
		owner: { input: "authorId" },
		context: { userId: "subject" },
	},
}) {
	override async execute() {
		return { post: new Post(this.input) };
	}
}
```

The same declaration, as a decorator of the class:

<!-- docs:code continue -->
```ts
@Access({ scopes: ["posts:write"] })
class PublishPostByDecorator extends useCaseOf({
	name: "PublishPost",
	blueprint,
	response,
}) {
	override async execute() {
		return { post: new Post(this.input) };
	}
}
```

## The declaration

| `access`                          | Who may call                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| not declared                      | Anyone: nothing is checked, as before.                                                                       |
| `{ public: true }`                | Anyone, said on purpose: the document marks the operation as public.                                         |
| `{}`                              | Any authenticated caller.                                                                                    |
| `{ scopes: [...] }`               | A caller that has **all** the scopes.                                                                        |
| `{ scopes, tenant: { context } }` | A caller that has all the scopes in the tenant of the call, or everywhere (see [below](#access-per-tenant)). |
| `{ owner: { input } }`            | A caller whose `subject` equals the input key `input` (a scalar key), as its property handles it.            |
| `{ owner: { input, claim } }`     | A caller whose claim `claim` equals that input key (a tenant, say).                                          |
| `{ context: { key: … } }`         | Any authenticated caller; the context key is filled from it (see below).                                     |
| `{ verified: true }`              | A caller whose email is [verified](#a-verified-email). Experimental.                                         |
| `{ secondFactor: true }`          | A caller who [signed in with a second factor](#asking-for-it-on-an-operation). Experimental.                 |

The options combine, and all of them must hold. `public: true` takes no other option. A declaration that does not fit the input throws `InvalidUseCaseDeclaration` when the use case is declared, as does a class whose `@Access` says something else than the access it already has. `PublishPost.access` is the frozen declaration, `app.describe().useCases.PublishPost.access` and `afora.json` carry it.

**The caller** is a `Principal`: `{ subject, scopes, tenants?, claims?, emailVerified?, secondFactor? }`. `scopes` are the ones held everywhere, `tenants` those held in each [tenant](#access-per-tenant). The sink that receives a request makes it from the credentials (a bearer token, a cookie) and passes it with the call; see the package of each sink for how it authenticates. A call with no principal is an anonymous one.

**`context`** fills keys of the [context](use-cases.md#context-and-metadata) of the call from the caller: `"subject"`, `"scopes"` or `"claims.<name>"`. The value replaces whatever the request sent for that key, so a use case that reads `this.context.userId` reads who was authenticated, never a header a client chose. A key the context of the operation does not declare throws `InvalidOutputStage` when the output is declared. This is also how the ownership of the [standard use cases](std-use-cases.md) is tied to the caller: their `owner: { context: "userId" }` option compares a field of the stored entity with that context key, inside the use case, with the one read it already makes.

**`owner`** compares a key of the input, before anything is read: it fits operations whose input names the owner (`/users/{id}/orders`). When the owner is a field of a stored entity, use the `owner` option of the standard use cases, or compare in the use case.

The input key is compared after its property handles it, the value the use case acts on: an `Email` trimmed and lowercased, a `Slug` slugified. The subject or claim is compared as it was issued, so it must already be in that form: an authenticator that receives `Ana@Example.com` from its identity provider puts `ana@example.com` in the principal. A value the property rejects is a `Forbidden` with `details.reason: "owner"`, and so is a claim that is not a string, a number or a boolean; a number is compared as text (`42` and the subject `"42"`).

<!-- card: access-levels | keywords: access, public, scopes, scope, authenticated, anonymous, who may call, 401, 403, unauthenticated, forbidden, protect, private route | names: Posts=repository, ListPosts=useCase, DeletePost=useCase -->
Without `access` anyone may call; `{ "public": true }` says so on purpose, `{}` asks for any signed-in caller, and `scopes` for all those listed, which the token carries (`token.scopes` or `scopesFrom` of `login`).

```json afora:partial
{
	"useCases": {
		"ListPosts": {
			"generic": "list",
			"repository": "Posts",
			"access": {
				"public": true
			}
		},
		"DeletePost": {
			"generic": "delete",
			"repository": "Posts",
			"access": {
				"scopes": ["posts:write"]
			}
		}
	}
}
```
<!-- /card -->

## Access per tenant

The same person may edit one project and only read another. `tenants` of the caller holds the scopes of each tenant, and `access.tenant` names the context key that gives the tenant of the call:

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.text })),
) {}
const Entries = repositoryOf({
	entity: Entry,
	actions: ["create", "findPage"],
	scope: { key: "projectId", context: "projectId" },
});

const tenant = { context: "projectId" } as const;
export const Newsroom = commandOf({
	name: "Newsroom",
	useCases: (ctx) => ({
		list: ctx.list(Entries, { access: { scopes: ["entries:read"], tenant } }),
		create: ctx.create(Entries, {
			access: { scopes: ["entries:write"], tenant },
		}),
	}),
});

// What an authenticator gives for someone who writes in one project and reads in another.
export const ana = {
	subject: "ana",
	scopes: [],
	tenants: {
		news: ["entries:read", "entries:write"],
		docs: ["entries:read"],
	},
};
```

- **Each scope counts when it is held everywhere or in that tenant.** A caller with `entries:write` in `scopes` writes in every project, and one whose `tenants` does not list the project has only their `scopes`.
- **The tenant checked is the tenant of the data.** It is the value a [scoped repository](repositories.md#tenants) reads from the same context key, after the context handles it: with a `ctx.slug` key, `My Site` is checked as `my-site`. The keys of `tenants` are compared as they were issued, so the authenticator gives them in that form. A number is compared as text. Declare the key with the same property in every use case of a call: one whose context turns the value into another tenant is refused before it runs, with the same 403 as a call that names none. Only the use cases of the call are compared: one built with `new`, or run with `run`, inside `execute` starts a call of its own and is not, so declare it in `dependencies`. A service that depends on the tenant reads the context of the command, so the command declares the key with the same property.
- **A call that names no tenant is refused,** with a 403 (`details.reason` is `"tenant"`), even for a caller who holds the scopes everywhere.
- **`tenant` needs `scopes`.** Without one it throws `InvalidUseCaseDeclaration`: it says where the scopes are held, and does not ask for a membership. For that, give every member of a tenant a scope, such as `project:member`, and ask for it.
- **The context of the operation declares the key,** or the output throws `InvalidOutputStage`, as for `context`.
- **It is the key of the scoped repositories the use case reaches,** its own, those of their relations and those of the use cases it calls: another key throws `InvalidUseCaseDeclaration`. A use case that reaches repositories scoped by two different context keys cannot use `access.tenant`, since the caller is checked in one tenant: give those repositories the same context key, or split the use case so that each part reaches one key and checks its own tenant. A use case that reaches no scoped repository may name any key. In `afora.json` it is the issue `invalid_access`.

The tenant may then come from a header or a path the client chooses, since the caller is checked in it. An authenticator written by hand returns `tenants`. With `auth.jwt`, `tenants` names the claim that holds them, `{ "<tenant>": [scopes] }`: a token without the claim holds scopes in no tenant, and one whose claim has another shape is a 401. `login` issues the claim from a key of the entity with `token.claims`, as any other.

For a check that depends on a row, a step asks for one more scope with [`ensure: "holds"`](use-cases.md#a-scope-of-the-caller).

<!-- card: tenant-access | keywords: tenant, per tenant, per project, role, roles, editor, member, membership, permission, scopes, workspace, organization, access.tenant, 403, forbidden | names: Entry=entity, Entries=repository, ListEntries=useCase, CreateEntry=useCase -->
`access.tenant` checks `scopes` in the tenant of the call, the context key that scopes the repository, or everywhere. A token holds them in the claim `auth.jwt.tenants` of the sink names: `{ "<tenant>": [scopes] }`; or `auth.team` reads the role of the member (card team-members).

```json afora:partial
{
	"entities": {
		"Entry": {
			"fields": {
				"projectId": "string",
				"title": "text"
			}
		}
	},
	"repositories": {
		"Entries": {
			"entity": "Entry",
			"scope": {
				"key": "projectId",
				"context": "projectId"
			}
		}
	},
	"useCases": {
		"ListEntries": {
			"generic": "list",
			"repository": "Entries",
			"access": {
				"scopes": ["entries:read"],
				"tenant": {
					"context": "projectId"
				}
			}
		},
		"CreateEntry": {
			"generic": "create",
			"repository": "Entries",
			"access": {
				"scopes": ["entries:write"],
				"tenant": {
					"context": "projectId"
				}
			}
		}
	}
}
```
<!-- /card -->

## Refusing an operation with no access

An operation with no `access` is open, and forgetting the declaration opens it. `outputOf` takes `access: { required: true }` to make that an error:

<!-- docs:code skip: a fragment, over a command Notes and the hono sink -->
```ts
const Api = outputOf({
	name: "Api",
	commands: [Notes],
	access: { required: true },
	pipe: [hono()],
});
```

When an operation of the output declares no `access`, `outputOf` throws `InvalidOutputStage`, and its `details.reason` names every such operation. `{ public: true }` is how to say that anyone may call it. The default does not change: without the setting nothing is refused, and the option is a choice of the output, not of a sink, so `hono`, `websocket`, `mcpTools` and any other sink are covered.

The check runs on the operations that are left after the transforms of the pipe, and only what the use case declared counts. One that a transform removes (`select`, say) does not count. A transform cannot add an operation, and an `access` it writes on an operation whose use case declared none does not count either, since the guard is made from the use case: that operation is undeclared. `.pipe(...)` on a declared output keeps the requirement and checks the operations it makes, with or without a sink; an output that an application serves again keeps it too, and `app.describe().outputs.<name>.access` shows `{ required: true }`. The requirement covers operations only. The topics of a WebSocket sink are not operations: they rely on `topics` and `authorize`, which the setting does not check. In `afora.json` it is the `access` of the output ([Required access](afora-json.md#required-access)).

## Enforcement

The check is made once per operation, when the output is declared, and runs inside `invoke` of the [operation](outputs.md), so every sink enforces it: `hono`, `websocket`, `mcpTools` and any sink written later.

| Failure                                                                          | Exception         | Status |
| -------------------------------------------------------------------------------- | ----------------- | ------ |
| No caller, or credentials not accepted                                           | `Unauthenticated` | 401    |
| A scope is missing (`details.scopes`)                                            | `Forbidden`       | 403    |
| `access.tenant`, and no tenant in the call, or another one in a use case it runs | `Forbidden`       | 403    |
| The caller is not the owner                                                      | `Forbidden`       | 403    |
| `access.verified`, and the email of the caller is not verified                   | `EmailNotVerified` | 403   |
| `access.secondFactor`, and the caller signed in without one                      | `SecondFactorRequired` | 403 |

They are exceptions of the `Output` layer, except `EmailNotVerified` and `SecondFactorRequired`, of `UseCase`, and are served as `application/problem+json` like any other; `details.reason` of `Forbidden` is `"scope"`, `"tenant"` or `"owner"` (and `"limit"`, of [Limiting calls](#limiting-calls)). The check comes before the input is validated, so an anonymous caller learns nothing about the input of a protected operation. Over HTTP, who calls is asked before the body is read: without a caller the answer is 401 whatever the body, while scopes, the tenant and the owner are checked once it was read, so a known caller without the scope gets the 400 of a body that is not valid JSON. In these cases the body is read first: on Fastify, whose own 413, 415 and 400 for a body it cannot read come before; on Elysia, for a body that is not `multipart/form-data`; on a route of [`webhooks`](outputs.md#webhooks), whose signature covers the bytes and is checked before the caller; and in an operation whose `invoke` a [transform](outputs.md) wraps or replaces, which asks by itself. Only the owner key is parsed, by its own property, once the caller is authenticated and has the scopes.

- **It fails closed.** A sink that passes no principal gets a 401 from every operation with an `access` other than `public`. Adding `access` to a use case served by a sink with no authentication configured closes that operation.
- **A call in process is trusted.** `new UseCase(input).execute()`, `app.run(...)` and `command.run(...)` are your own code and are not checked: the boundary is the output. So is a use case run as a dependency of another: only the `access` of the operation that was called is asked, its `flag` included. A use case whose plugin checks its caller says so: [`retrieverOf`](rag.md#security-of-the-retriever) checks the caller, the scopes, the tenant and `verified`, and not the flag.
- **The `statuses` of an output** can still change the status of either exception, by name.

<!-- card: jwt-auth-on-sink | keywords: jwt, bearer, token, auth, secret, JWT_SECRET, sink, hono, authorization header, 401, unauthenticated, expired, HS256, authenticate | names: Api=output -->
A sink reads a bearer token with `auth.jwt`; its `secret` is the name of an environment variable holding at least 32 characters. A route with an `access` and no valid token is a 401.

```json afora:partial
{
	"outputs": {
		"Api": {
			"pipe": [
				{
					"sink": "hono",
					"options": {
						"basePath": "/api",
						"auth": {
							"jwt": {
								"secret": {
									"env": "JWT_SECRET"
								}
							}
						}
					}
				}
			]
		}
	}
}
```
<!-- /card -->

## Limiting calls

**Experimental.** Next to `access`, `limits` says how many times a use case may be called in a window of time. It is for a rule of the domain, such as four tickets a day per person and event. A limit for the whole API stays a middleware of your server ([Providers](providers.md)).

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ eventId: ctx.text, ownerId: ctx.id })),
	{ name: "Ticket" },
) {}
const Tickets = repositoryOf({
	entity: Ticket,
	actions: ["create"],
	provider: inMemoryProvider(),
});

export const BoxOffice = commandOf({
	name: "BoxOffice",
	useCases: (ctx) => ({
		buy: ctx.create(Tickets, {
			owner: { context: "userId" },
			access: { context: { userId: "subject" } },
			limits: [
				{ max: 4, per: ["subject", "input.eventId"], window: { days: 1 } },
				{ max: 10, per: "subject", window: { minutes: 1 } },
			],
		}),
	}),
});
```

`limits` is a setting of `useCaseOf`, of `implementationOf` and of every standard use case, and a key of a use case in `afora.json`. `window` is a duration from 1 second to 366 days, and `per` says what each count is for:

| `per`             | Counts per                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `"subject"`       | who calls, with the claim `iss` when the authenticator gives one. Needs an `access` that asks who calls, if only `{}`               |
| `"claims.<name>"` | a claim of who calls, such as an organization. Needs the same                                                                       |
| `"context.<key>"` | a key of the context, such as the address of the caller. [Where it comes from](#limiting-attempts) decides whether it can be forged |
| `"input.<key>"`   | a key of the input, as its property gives it: `ctx.email` trims and lowercases, a `string` does not                                 |
| a list            | the values together: one count per person and event. For two limits that each count alone, declare two                              |

- **Every output enforces them,** inside `invoke` of the operation: after the `access`, and before the use case runs. A call made in process is trusted and not counted, as for `access`.
- **Every call that gets there counts,** also one that fails later and one repeated with an [idempotency key](idempotency.md). They are counted in the order declared, and the first limit that is passed refuses the call, which then spends none of the others. For failed sign-ins only, use [`attempts`](#limiting-attempts).
- **A key without a value never shares a count.** A key of the input or of the context must be required, scalar and not sensitive, or the declaration is refused, also for a key of the entity that a standard use case takes, and the password or the token of `login`, `changePassword`, `refresh` and `logout`. A key that a record declared later makes sensitive is refused by the output. A value that its property refuses is the usual 400 of the use case, and the call counts nowhere. A claim the caller lacks, or a blank text, is a 403 (`Forbidden`, with `details.reason` `"limit"`).
- **The answer** is the 429 of [Limiting attempts](#limiting-attempts), with the `code` `"limit_reached"`. The operation has `UseCaseLimitReached` among its `errors`, so the OpenAPI document and the generated clients know it. A contract you write yourself lists it in its `errors`.
- **The counts** live in the same counter as those of `attempts`, with the same rules: fixed windows, in the memory of the application unless you give one that the instances share, only a digest of the values, and a call refused when the counter fails, which the error `limit-not-counted` of the log tells. Each operation of each application counts on its own, `BoxOffice.buy` here. Applications that share a counter need [different names, or a prefix for each](#limiting-attempts).
- **A limit per tenant alone,** such as `per: "context.workspaceId"`, on a use case that checks the member inside (no `access.tenant` with `scopes`), counts the calls of accounts outside the team too: put `"subject"` in the list, or give the access `tenant` and `scopes`.
- **Each API key is a subject of its own,** so a limit per `"subject"` counts each key apart, also those that one account made.
- **Several issuers.** The tokens afora reads itself (`auth.jwt`, `jwtOf`) keep the issuer out of the claims, so `"subject"` counts by the subject alone. If an application accepts callers of several issuers, its authenticator must put `iss` in the claims, or make each subject unique among them, as for an [idempotency key](idempotency.md#whose-key-it-is).

## In the OpenAPI document

With `security.schemes` in the options of the sink, an operation with an `access` gets its `security` from the declaration: the `default` scheme, else the only scheme, with the declared `scopes`. `{ public: true }` is `security: []` under a `default`. Each such operation documents a `401`, and a `403` when it declares `scopes`, an `owner` or `verified`. An operation whose `limits` count per a claim, a key of the input or a key of the context documents a `403` too, also when it is public: a [blank value](#limiting-calls) is refused with one. An entry in `security.operations` still documents an operation by hand, but `false` on an operation with an `access` throws `InvalidOutputStage`: the document would call public what the output refuses.

## Changing a password

`update` never takes the `password` of an `authenticatable` entity, nor any sensitive key: a `PATCH /users/{id}` that took it would let any caller who can reach it set another user's password. `changePassword` is the use case for it: it asks for the current password, checks it with `verifyPassword` and throws `UseCaseInvalidCredentials` (401, the error of `login`) when it does not match, then stores the hash of the new one, checked by the password rules (`InvalidUseCaseInput`, a 400).

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{
		change: ["name"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const Users = repositoryOf({
	entity: User,
	actions: ["findById", "findByEmail", "create", "update"],
});

const self = { key: "id", context: "userId" } as const; // the user is the caller
const Account = commandOf({
	name: "Account",
	useCases: (ctx) => ({
		rename: ctx.update(Users, { owner: self }), // { id, name? }: no password
		changePassword: ctx.changePassword(Users, {
			owner: self,
			access: { context: { userId: "subject" } },
			route: { method: "post", path: "/users/{id}/password" },
		}),
	}),
});
```

`owner: { key: "id", context }` compares the id of the entity with the caller, so a user changes only their own password; the access `context: { userId: "subject" }` fills that context from the token. Someone who forgot the password uses [a link sent by email](#a-forgotten-password).

**Login does not tell which emails exist.** When the email is unknown, `login` still verifies the password given against a hash of a password nobody has, made once by the configured hasher on the first such login (not at import), and answers the same `UseCaseInvalidCredentials`, so the time of the answer is the same for a known and an unknown email. A stored hash the default hasher cannot read gets that answer too, in the same time (see [Runtime](runtime.md#password-hashing)).

<!-- card: change-password | keywords: change password, changePassword, update password, current password, reset, password, owner, self, own account, 401 | names: Users=repository, ChangePassword=useCase -->
`update` never takes a password. `changePassword` asks for the current one (wrong is a 401) and `owner: { key: "id", context }` limits it to the caller's own account.

```json afora:partial
{
	"useCases": {
		"ChangePassword": {
			"generic": "changePassword",
			"repository": "Users",
			"options": {
				"owner": {
					"key": "id",
					"context": "userId"
				}
			},
			"route": {
				"method": "post",
				"path": "/users/{id}/password"
			},
			"access": {
				"context": {
					"userId": "subject"
				}
			}
		}
	}
}
```
<!-- /card -->

## Tokens and sessions

**Stable.** `jwtOf`, its options and `InvalidJwtOptions` come from `@afora/core/adapters`: the signer, the verifier and the `authenticator` follow the compatibility policy. So do the ready-made sessions built on them, since 27.2.0-beta.5: `login`, `refresh` and `logout` with `token` (`StdTokenOptions`) and `sessions`, and the record plugin `session`. [Sessions that are stable](api-tiers.md#sessions-that-are-stable) lists what that covers; what is not covered says **Experimental** where it is described.

afora ships one ready-made way to authenticate: JSON Web Tokens signed with a shared secret (HMAC), on Web Crypto, so the same code runs on Bun, Node and Workers. It is three pieces that share one set of options.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { hono } from "@afora/hono";

class User extends entityOf(
	blueprintOf((ctx) => ({ roles: ctx.list.string })),
	{
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const Users = repositoryOf({
	entity: User,
	actions: ["findById", "findByEmail", "create"],
});
class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const Posts = commandOf({
	name: "Posts",
	useCases: resourceOf(
		repositoryOf({ entity: Post, actions: ["findById", "findPage", "create"] }),
		{ path: "/posts", actions: ["get", "list", "create"] },
	),
});

const token = {
	secret: { env: "JWT_SECRET" }, // at least 32 characters
	issuer: "blog",
	expiresIn: 900, // seconds; the default
	refresh: { expiresIn: 60 * 60 * 24 * 30 },
	scopesFrom: "roles", // a key of the entity that holds its scopes
} as const;

const Auth = commandOf({
	name: "Auth",
	useCases: (ctx) => ({
		register: ctx.register(Users, {
			values: { roles: [] }, // the token is made from roles: never from the input
			route: { method: "post", path: "/users", status: 201 },
		}),
		login: ctx.login(Users, {
			token,
			route: { method: "post", path: "/login" },
		}),
		refresh: ctx.refresh(Users, {
			token,
			route: { method: "post", path: "/refresh" },
		}),
	}),
});

const Api = outputOf({
	name: "Api",
	commands: [Auth, Posts],
	pipe: [
		hono({ auth: { jwt: { secret: { env: "JWT_SECRET" }, issuer: "blog" } } }),
	],
});
```

- **`login` with `token`** answers `{ item, token }`, and `refreshToken` too with `refresh`. The token is signed for the entity: its `id` is the subject, its scopes are `scopes` (a fixed list) plus the list held by the key `scopesFrom`, and `claims: { tenant: "tenantId" }` copies keys of the entity into claims. Each scope is a scope token: not empty, without spaces or control characters, since a token keeps its scopes space separated. A fixed scope that is not one throws `UseCaseUnavailable` when the use case is declared, and `login` gives no token to an entity that holds one (a 500). `claims` cannot name a registered claim (`sub`, `scope`, `iat`, `exp`, `nbf`, `iss`, `aud`, `use`): `UseCaseUnavailable` too.
- **`register` does not take the keys a token is made from.** Whoever calls `register` would otherwise choose their own scopes and claims. So a `register` whose input takes a key that the `token.scopesFrom` or `token.claims` of a `login` or `refresh` of the same entity reads, or the `token.versionFrom` key of any use case of the same entity, throws `UseCaseUnavailable` at declaration, whichever of them is declared first and in whatever command. A key that the entity [derives](records.md#derived-keys) from what the input gives counts as taken, and `omit` is not enough for it. Set the key with `values` (or leave an optional one out with `omit`), and change it with a use case that only an administrator can call. A class that extends the entity and keeps its `name`, or an entity it extends that has that name, counts as the same entity. A register that only an administrator can call may take them instead: `takesTokenKeys: true` lets its input take the keys a token is made from. It needs an `access` that asks for `scopes` (`authenticated: true` alone, no `access`, a public one or any other value of the option throws `UseCaseUnavailable` at declaration), and the use case is then enforced as any other with that access. `takesTokenKeys` does not lift the refusal for the key of `token.versionFrom`, which every `register` refuses: a new entity starts at its default version (set it with `values`). The record of these keys is kept per process, not per application: two applications in the same process can share one database or store (the same drizzle URL, or providers registered under one name), so a public register of one that takes `roles` next to a login of the other that reads them would still let a caller sign up as an admin and log in with it. So the check spans every command and application of the process, and `takesTokenKeys: true` is how an administrator's register takes those keys.
- **`refresh`** takes `{ refreshToken }` and answers a new `{ token, refreshToken }`, if the entity still exists. A refresh token is signed for that use only: it is not accepted as an access token, nor the other way round.
- **A refresh token belongs to its account, and not only to its id.** It says when the account was created (its claim `since`), so an account made later with the id of a deleted one refuses it. This matters when an id can be used again, as with `id: Key`. An account whose row has no `createdAt`, in a table that existed before afora, cannot be told from a later one and is not compared: fill the column if its ids can be used again. Filling it, or the first `update` of such an account, which stores one, ends its refresh tokens once: the person signs in again.
- **A refresh token belongs to its entity.** It is signed for the refresh of the entity that issued it (its `use` names the entity, `refresh:<Entity>`), so the `refresh` of another entity refuses it as it refuses any invalid token (`Unauthenticated`, 401), even when the two share the secret and an id. An access token names its entity by id only (the subject): where several authenticatable entities share a secret, scopes and owner checks read that id alone, so give such entities ids that cannot be the same (the default `Id`, a UUID v7) or tell them apart by their scopes.
- **`auth.jwt`** in the options of a sink that serves HTTP is the authenticator: it reads `Authorization: Bearer <token>` (another header with `header`), verifies it and gives the `Principal` that the [access](#the-declaration) of each use case is checked against. The OpenAPI document gets the matching security scheme. An `authenticator` given in the hooks of the sink replaces it.
- **The secret is named, never written.** These options are described by `describe()` and stored in `afora.json`, so `secret` is `{ env: "NAME" }` there; the variable is read when the first token is signed or verified, and a missing or short one throws `InvalidJwtOptions`.

A token is refused, with a 401, when it is malformed (a signature not in the one encoding `sign` gives included), signed with another secret or algorithm (the algorithm is the one of the options, never the one the token names), expired, or of another issuer, audience or use.

**Sessions in cookies.** The route of a use case can send keys of its response as cookies, with [`setCookie`](use-cases.md#routes), and read input keys from cookies, with `cookie`. So a browser session is the same three use cases with other routes:

<!-- docs:code continue -->
```ts
const sid = { name: "sid" }; // HttpOnly; Secure; SameSite=Lax; Path=/
const rid = { name: "rid", path: "/refresh", maxAge: 60 * 60 * 24 * 30 };

const Session = commandOf({
	name: "Session",
	useCases: (ctx) => ({
		login: ctx.login(Users, {
			token,
			route: {
				method: "post",
				path: "/login",
				setCookie: { token: sid, refreshToken: rid },
			},
		}),
		refresh: ctx.refresh(Users, {
			token,
			route: {
				method: "post",
				path: "/refresh",
				cookie: { refreshToken: "rid" },
				setCookie: { token: sid, refreshToken: rid },
			},
		}),
		logout: ctx.logout(Users, {
			route: {
				method: "post",
				path: "/logout",
				setCookie: { token: sid, refreshToken: rid },
			},
		}),
	}),
});

// and the sink reads the token from the cookie:
hono({
	auth: {
		jwt: { secret: { env: "JWT_SECRET" }, issuer: "blog", cookie: "sid" },
	},
});
```

The tokens then never reach the body, and `logout`, which answers empty tokens, removes both cookies.

A browser sends the cookie with every request to the API, a form posted from another page included (with `SameSite=Lax`, the default, only from a page of the same site). The routes read a body only as JSON (see [Serving HTTP](outputs.md)): a form's `text/plain`, `application/x-www-form-urlencoded` or `multipart/form-data` body is a 415, and a page of another origin can send `application/json` only after a CORS preflight that the server allows. A request with no body and no `content-type` is still read as `{}`, so an operation whose input is all optional (`logout`, `refresh`) can be called that way: keep `SameSite` at `Lax` or `Strict`, and check the `Origin` of such requests in a middleware where the cookie is `SameSite=None` or other sites share the domain.

**Ending sessions.** Tokens are not stored, but a refresh token can carry a version kept on the entity. `token.versionFrom` names that key: a required integer key of the entity, in its `change` list and `sensitive` (so `update` never takes it as input: a caller who could set it back would revive the refresh tokens a logout ended). Give the same `token` to `login`, `refresh`, `logout` and `changePassword` of the entity:

<!-- docs:code continue -->
```ts
class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, sessionVersion: ctx.integer })),
	{
		change: ["name", "sessionVersion"],
		sensitive: ["sessionVersion"], // never an input of update, masked in responses
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const Members = repositoryOf({
	entity: Member,
	actions: ["findById", "findByEmail", "create", "update", "increment"],
});

const versioned = { ...token, versionFrom: "sessionVersion" } as const;
const self = { key: "id", context: "userId" } as const; // the member is the caller
const caller = { context: { userId: "subject" } } as const;

const Sessions = commandOf({
	name: "Sessions",
	useCases: (ctx) => ({
		register: ctx.register(Members, { values: { sessionVersion: 0 } }),
		login: ctx.login(Members, { token: versioned }),
		refresh: ctx.refresh(Members, { token: versioned }),
		logout: ctx.logout(Members, {
			token: versioned,
			owner: self,
			access: caller,
			route: { method: "post", path: "/logout" },
		}),
		changePassword: ctx.changePassword(Members, {
			token: versioned,
			owner: self,
			access: caller,
		}),
	}),
});
```

- **A refresh token carries the version.** `login` and `refresh` copy the value of the key into the `ver` claim of each refresh token they issue. `refresh` loads the entity and compares: a refresh token whose version is not the stored one, or that has none (one issued before the option), is refused with `UseCaseInvalidCredentials` (401), the answer to any invalid token. `versionFrom` needs `refresh`.
- **Adding 1 ends the sessions.** `logout` and `changePassword` given the option add 1 to the version with `increment` (atomic, so a login at the same time loses nothing), after the password is stored: every refresh token issued before stops refreshing. Any other use case can do the same (`Members.increment(id, { sessionVersion: 1 })`), to end the sessions of a member whose roles were taken away, say.
- **`logout` needs the caller.** With the option, it takes `owner: { key: "id", context }`, and the access that fills that context: it ends the sessions of whoever calls it, never of an id the input names. A call with no caller is refused (401 over HTTP, an invalid context in process) and changes nothing, cookies included. A caller that is no longer stored has nothing to end, and gets the empty tokens. `logout` and `changePassword` read only `versionFrom` of `token`: the options of `login` as they are, or `{ versionFrom }` alone.
- **A write of the whole entity can undo an increment.** A use case that reads the entity and writes it back (`update`, `publish`, `tag`, one written by hand) stores the version it read: an increment that lands in between, a `logout` or a rotating `refresh`, is lost, and the refresh tokens it ended refresh again. `changePassword` reads the stored version again right before it writes, after the slow password checks, so the window is one read and one write. To close it, make the entity versioned (`versioned: true`, see [Entities](entities.md#versioned-entities)): such a write then fails with `RepositoryConcurrencyConflict` instead.
- **Access tokens are not checked again, unless the sink checks them.** An access token is verified by its signature only, with no read: one issued before a logout or a password change stays valid until it expires. Keep `expiresIn` short; a change takes effect for an access token within that time at most. With `versionFrom`, the access token carries the version in its `ver` claim too, and `auth.check` on the sink compares it on each request (see [Checking the token on each request](#checking-the-token-on-each-request)). `token.claims` cannot then name `ver`.
- **`rotate: true` makes a refresh token single-use.** `refresh` then adds 1 to the version and issues the new refresh token with the new value, so the refresh token it was given stops working. Since the version belongs to the entity, not to a device, a refresh on one device ends the sessions of the others: each must log in again. Of two refreshes of the same token, however close, exactly one succeeds: the version is compared after the atomic increment, and only the one that took it from the version the token carries to the next is accepted. The others still added 1, so a token refreshed twice at once (two tabs, a replay) can end the new session too. A refresh token that was already rotated is refused before any increment. `rotate` needs `versionFrom`, and `refresh` then needs the action `increment`.

A key that is not a required, sensitive integer in the `change` list, `rotate` without `versionFrom`, a repository without `increment`, or a `logout` without `owner: { key: "id" }` throws `UseCaseUnavailable` when the use case is declared. Without `versionFrom` nothing changes: refresh tokens carry no version and `logout` only gives empty tokens.

**What it does not do.** Tokens are not stored. Without `versionFrom`, a token already issued is valid until it expires, and `logout` only removes cookies; with it, refresh tokens can be ended, and access tokens live until they expire unless the sink checks them on each request ([`auth.check`](#checking-the-token-on-each-request)). A session per device, with refresh tokens used once and a reuse that ends the session, is [`sessions`](#sessions-per-device). Keep `expiresIn` short and let `refresh` renew it; an entity that was deleted, softly too, neither signs in nor refreshes, whether or not its repository declares `deletion: "soft"`. For asymmetric keys, a deny-list of access tokens or an identity provider, write the `authenticator` hook and your own use cases; the declaration of access does not change.

**By hand.** `jwtOf(options)` (stable, from `@afora/core/adapters`) is the same signer on its own: `sign({ subject, scopes?, claims? }, { expiresIn?, use? })`, `verify(token, { use? })` and `authenticator({ header?, cookie? })`. Here the secret may be the text itself. `sign` rejects with `InvalidJwtOptions` a scope that is not a scope token, and leaves out of the token a claim with a registered name: those are the token's own.

```ts
import { jwtOf } from "@afora/core/adapters";
import { hono } from "@afora/hono";

declare const user: { id: string }; // the signed-in entity

const secret = process.env.JWT_SECRET;
if (!secret) throw new Error("JWT_SECRET is not set");

const jwt = jwtOf({ secret, issuer: "blog" });
const token = await jwt.sign({ subject: user.id, scopes: ["posts:write"] });
hono({}, { authenticator: jwt.authenticator() });
```

### Sessions per device

`token.versionFrom` ends every session of an entity at once. To end one device and not the others, and to use each refresh token once without logging the other devices out, give `login`, `refresh` and `logout` a sessions repository: `sessions`, a repository of an entity with the `session` record plugin (`subject`, the id of who logged in, and `generation`), with the actions `create`, `findById`, `increment` and `delete`.

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
const Members = repositoryOf({
	entity: Member,
	actions: ["findById", "findByEmail", "create"],
});

class Device extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Device",
		plugins: (ctx) => [ctx.session],
		expires: { after: { days: 30 } }, // the longest a session lives, refreshes included
	},
) {}
const Devices = repositoryOf({
	entity: Device,
	actions: ["create", "findById", "increment", "delete"],
});

const token = {
	secret: { env: "JWT_SECRET" },
	issuer: "blog",
	refresh: { expiresIn: 60 * 60 * 24 * 30 },
} as const;
const rid = { name: "rid", path: "/auth", maxAge: 60 * 60 * 24 * 30 };

const Auth = commandOf({
	name: "Auth",
	useCases: (ctx) => ({
		login: ctx.login(Members, {
			token,
			sessions: Devices,
			route: {
				method: "post",
				path: "/auth/login",
				setCookie: { refreshToken: rid },
			},
		}),
		refresh: ctx.refresh(Members, {
			token,
			sessions: Devices,
			route: {
				method: "post",
				path: "/auth/refresh",
				cookie: { refreshToken: "rid" },
				setCookie: { refreshToken: rid },
			},
		}),
		logout: ctx.logout(Members, {
			sessions: Devices,
			route: {
				method: "post",
				path: "/auth/logout",
				cookie: { refreshToken: "rid" },
				setCookie: { refreshToken: rid },
			},
		}),
	}),
});
```

- **One session per login.** Each `login` stores a session for the entity, at generation 0, and its refresh token carries the session (`sid`), the generation (`gen`) and an id of its own (`jti`). The access token carries `sid` alone, so that [the use cases of a caller](#the-sessions-of-a-caller) know which session calls: `token.claims` cannot then name `sid`. Nothing else of the session goes into a token.
- **Each refresh token is used once.** `refresh` reads the session the token names, and accepts the token only when the session belongs to its subject and is at the generation the token carries. It then adds 1 to the generation with `increment` and issues the new refresh token with the new value. A refresh on one device leaves the sessions of the other devices as they were.
- **A reuse ends the session.** A refresh token of an older generation is one that was already used: a copy of it was stolen, or replayed. `refresh` then deletes the session, so every refresh token of it, the newest one included, is refused with `UseCaseInvalidCredentials` (401). Two refreshes of the same token at the same moment count as a reuse too: the generation is compared after the increment, and only the refresh that took it from the generation the token carries to the next is accepted; the other finds a generation it did not expect and deletes the session, so the winner's new token is refused as well. There is no grace window: two tabs that refresh at once log that device out (as the OAuth 2.0 security best current practice advises for refresh token rotation). So does a client that sends a refresh token again because the answer was lost on the way: its person logs in again.
- **The one use holds on every provider.** It rests on `increment`, which each provider does in one atomic write and which gives back the value it stored: the in-memory provider runs writes one at a time, drizzle runs one `UPDATE ... SET generation = generation + 1 ... RETURNING`, and DynamoDB one `UpdateItem` with `ReturnValues: ALL_NEW`. Of any number of concurrent refreshes of one token, at most one gets the generation that is accepted.
- **The end stands in a transaction too.** In a command with `transaction: true`, `refresh` with `sessions` runs outside of it: each of its writes is atomic, and a refusal would otherwise roll back the end of the session. Run it as an operation of a command, not inside a use case of yours with a transaction. A class that extends it runs in the transaction, all of it, since what it adds may count on one: a refusal then rolls the end of the session back too.
- **No input of an `update` sets the generation, nor the subject.** An entity that lists `subject` in its `change` is refused at declaration. `generation` is sensitive: the standard `update` never takes it, so one over an entity with no other change key is refused when it is declared, and responses mask it. If anything besides these use cases writes the sessions, such as an `update` of the name of a device, make their entity `versioned`: a repository stores the whole entity, so a write that read the session before a refresh would put the generation back, and `versioned` refuses it (`RepositoryConcurrencyConflict`).
- **`logout` ends its session only.** With `sessions` its input is `{ refreshToken }` (from the body, or from a cookie with `route.cookie`), and it needs no caller, so it works after the access token expired. It verifies the token as the `login` and `refresh` of the same sessions repository sign them, and deletes the session it names. A token that does not verify, or names no session of its subject, changes nothing and still gets the empty tokens. A `logout` run in a process that declares no `login` or `refresh` of the same entity and sessions repository has nothing to verify the token by, and throws `UseCaseUnavailable`. Give the refresh cookie a `path` that covers both `refresh` and `logout` (`/auth` above).
- **With `token.versionFrom` as well**, `refresh` checks both: the version against the entity and the generation against the session. The version stays the way to end every session at once (`changePassword`, a log out everywhere, a role taken away). `token.rotate` cannot go with `sessions`: rotating the version would end the sessions of the other devices again.
- **A refresh token of a session goes through `sessions` only.** A `refresh` of the same entity declared without `sessions` refuses a refresh token that names a session, as it refuses one it cannot verify, so that a token is never used past its one use or after its session ended.

- **An entity of sessions for each entity of accounts.** A session holds the id of its account and not whose id it is. Two entities of accounts whose ids may be the same (`Serial`, `Key` or an id strategy of your own) cannot share one: the second is refused when it is declared. Those with the default ids or `Uuid` can.

`sessions` without `token.refresh`, with `token.rotate`, or naming a repository without the `session` plugin or one of the four actions throws `UseCaseUnavailable` when the use case is declared. A session that is never refreshed lives until `expires`; expired rows stay in the database until you delete them. Each refresh costs one read and one atomic write on the sessions repository. Without `sessions` nothing changes: the same claims, the same steps, and `logout` takes no input.

#### Deleting an account

`delete` of an account removes the account alone. Its sessions, the row of its [second factor](#a-second-factor) and its [identities](#an-identity-provider) are of other entities: delete them with it, those whose `subject`, or `userId` for the identities, is the id of the account, in one [transaction](../packages/drizzle/README.md#transactions) where the provider has them. And do not give an account id twice, since all that names an account names it by its id. The ids afora generates are never the same; with `Key`, or a table that numbers its rows again after a delete (an SQLite key without `AUTOINCREMENT`), it is yours to hold.

### The sessions of a caller

**Experimental.** Three standard use cases, over the sessions repository itself, show a person where they are signed in and end what they choose: `sessionList`, `sessionRevoke` and `sessionRevokeAll`.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { hono } from "@afora/hono";

class Person extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
const People = repositoryOf({
	entity: Person,
	provider: inMemoryProvider(),
	actions: ["findByEmail"],
});

class SignIn extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "SignIn",
		plugins: (ctx) => [ctx.session, ctx.sessionDevice],
		expires: { after: { days: 30 } },
	},
) {}
const SignIns = repositoryOf({
	entity: SignIn,
	provider: inMemoryProvider(),
	actions: [
		"create",
		"findById",
		"increment",
		"delete",
		"findPage", // sessionList
		"findMany", // sessionRevokeAll
	],
});

const mine = {
	owner: { key: "subject", context: "userId" },
	access: { context: { userId: "subject" } },
} as const;

const Signed = commandOf({
	name: "Signed",
	useCases: (ctx) => ({
		login: ctx.login(People, {
			token: {
				secret: { env: "JWT_SECRET" },
				refresh: { expiresIn: 60 * 60 * 24 * 30 },
			},
			sessions: SignIns,
			device: { label: "context.userAgent" }, // and address, if you need it
			route: { method: "post", path: "/login" },
			access: { public: true },
		}),
		list: ctx.sessionList(SignIns, {
			...mine,
			route: { method: "get", path: "/sessions" },
		}),
		revoke: ctx.sessionRevoke(SignIns, {
			...mine,
			route: { method: "delete", path: "/sessions/{id}" },
		}),
		revokeAll: ctx.sessionRevokeAll(SignIns, {
			...mine,
			route: { method: "post", path: "/sessions/end" },
		}),
	}),
});

export const Api = outputOf({
	name: "Api",
	commands: [Signed],
	pipe: [
		hono({
			auth: { jwt: { secret: { env: "JWT_SECRET" } } },
			context: { headers: { userAgent: "user-agent" } },
		}),
	],
});
```

- **`sessionList`** takes `{ limit?, offset? }` (100 at most) and answers `{ items, total, limit, offset }`, the last made first. An item is `{ id, createdAt, lastUsedAt, expiresAt, current }`, with `label` and `address` when the entity has the plugin `sessionDevice`. It never has a token, nor how many times one was used. `lastUsedAt` is the last write of the session: its login or its last refresh, and any write of yours. `current` marks the session of the access token that calls.
- **`sessionRevoke`** takes `{ id }` and answers `{ done: true }`. A session of another account is a 404, the same as one that does not exist.
- **`sessionRevokeAll`** ends them all and answers `{ revoked }`, how many. With `{ keepCurrent: true }` it keeps the one that calls. A caller with no session to keep gets a 403 and nothing ends: a token of a `login` without `sessions`, one issued before 27.2.0-beta.5, or a call in process.
- **`owner: { key: "subject", context }` is required,** so none of the three can be declared for the sessions of everyone. With a [`scope`](repositories.md#tenants) in the repository, they stay in the tenant of the call too.
- **A session that ended reaches no other.** An access token lives until it expires, but these three refuse one whose session is gone (401). An [API key](#api-keys) has no sessions, and gets a 403.
- **`expires` is required by `sessionList`.** Every read leaves out a session past its date, and no refresh works on it. Give it the life of the refresh token at least. Removing the rows for good is up to the [database](entities.md#records-that-expire).
- **Declare an index on `subject`,** `indexes: { bySubject: { where: ["subject"], orderBy: "createdAt" } }` on the repository of the sessions ([Indexes](repositories.md#indexes)): the list and the end of all the sessions ask by it, and without one a store reads every session to answer.

**What a session keeps of the device.** `device` of `login` and `emailLinkFinish` names the context keys that hold the user agent (`label`) and the address (`address`) of the caller, which the sink fills. Neither is kept unless you name it. The plugin `sessionDevice` adds the two optional keys: only an application that wants them gets the columns. They are written at the login; a refresh does not change them. Both come from the request, so anyone can write anything in them: control and invisible characters are removed, and the rest is cut at 200 and 64 characters. Show them as text, escaped as any other, and decide nothing on them. An address is personal data: keep it only if you need it.

**What ends a session, and what does not:**

| What happens                                             | Refresh tokens issued before                                                     | The stored sessions       |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------- |
| `logout`, `sessionRevoke`                                | that session no longer refreshes                                                 | that one is deleted       |
| `sessionRevokeAll`                                       | none refreshes, but the one kept                                                 | deleted, but the one kept |
| `changePassword` with `sessions`                         | none refreshes                                                                   | all deleted               |
| `changePassword` with `token.versionFrom` only           | none refreshes                                                                   | stay in the list          |
| `changePassword` with neither                            | **still refresh**                                                                | stay                      |
| `passwordResetFinish`, which needs `token.versionFrom`   | none refreshes                                                                   | deleted with `sessions`   |
| `changeEmail` and `emailVerifyFinish`                    | still refresh                                                                    | stay                      |
| An API key made or revoked                               | no change                                                                        | no change                 |
| A refresh token used twice                               | that session no longer refreshes                                                 | that one is deleted       |

- **Give `sessions` to `changePassword` and `passwordResetFinish`** when a person can see their sessions: the repository then needs `findMany` and `delete`. With `token.versionFrom` as well, a login with the old password that is in progress meanwhile is refused at its first refresh; without it, that session stays.
- **An access token issued before lives until it expires,** 15 minutes by default, whatever ended its session. [`auth.check`](#checking-the-token-on-each-request) compares the token version, so it stops at once what a new password ended, and does not see that one session was revoked. Keep `expiresIn` short.

<!-- card: signed-in-devices | keywords: devices, signed in, sign out everywhere, log out all, revoke, end session, user agent, sessionList, sessionRevoke | names: Device=entity, Devices=repository, Sessions=useCase, EndSession=useCase, EndSessions=useCase -->
Give `login`, `refresh` and `logout` `"sessions": "Devices"` and a `token` with `refresh`. Input of `EndSessions`: `{ "keepCurrent"?: true }`.

```json afora:partial
{
	"entities": {
		"Device": {
			"fields": {},
			"plugins": ["session"],
			"expires": { "after": { "days": 30 } }
		}
	},
	"repositories": { "Devices": { "entity": "Device" } },
	"useCases": {
		"Sessions": {
			"generic": "sessionList",
			"repository": "Devices",
			"options": { "owner": { "key": "subject", "context": "userId" } },
			"access": { "context": { "userId": "subject" } }
		},
		"EndSession": {
			"generic": "sessionRevoke",
			"repository": "Devices",
			"options": { "owner": { "key": "subject", "context": "userId" } },
			"access": { "context": { "userId": "subject" } }
		},
		"EndSessions": {
			"generic": "sessionRevokeAll",
			"repository": "Devices",
			"options": { "owner": { "key": "subject", "context": "userId" } },
			"access": { "context": { "userId": "subject" } }
		}
	}
}
```
<!-- /card -->

### A link sent by email

**Experimental.** Three standard use cases sign a person in with a link sent to their email, and give the tokens and sessions of `login`:

1. **`emailLinkStart`** takes `{ email }`. It sets a cookie in the browser, asks a [job](jobs.md) for the link and answers.
2. **`emailLinkSend`** is what that job runs. It makes the token, stores its digest and sends the link, when the email has an account it may open.
3. **`emailLinkFinish`** takes the token from the page the link opens and the cookie from the browser, uses the link once and answers `{ item, token, refreshToken? }`.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { deliveriesOf, Delivery } from "@afora/core/experimental";
import { Mail } from "@afora/mail";
import { smtpMail } from "@afora/mail/smtp";

class Reader extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email, plan: ctx.string })),
	{ unique: ["email"] },
) {}
const Readers = repositoryOf({
	entity: Reader,
	actions: ["findByEmail", "create"],
});

// One row for each email: its last link.
class SignInLink extends entityOf(
	blueprintOf(() => ({})),
	{ name: "SignInLink", versioned: true, plugins: (ctx) => [ctx.emailLink] },
) {}
const Links = repositoryOf({
	entity: SignInLink,
	actions: ["findByEmail", "findByDigest", "create", "update"],
});

const SendLink = StdUseCases.context.emailLinkSend(Readers, {
	name: "SendLink",
	links: Links,
	mail: Mail,
	url: { env: "SIGN_IN_PAGE" }, // https://app.example/enter
	signUp: true,
});

const Entrance = commandOf({
	name: "Entrance",
	useCases: (ctx) => ({
		start: ctx.emailLinkStart(Readers, {
			job: "sendLink",
			route: { method: "post", path: "/auth/link" },
			access: { public: true },
		}),
		finish: ctx.emailLinkFinish(Readers, {
			links: Links,
			token: { secret: { env: "JWT_SECRET" } },
			create: { values: { plan: "free" } },
			route: { method: "post", path: "/auth/enter" },
			access: { public: true },
		}),
	}),
});

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "library",
	provider: inMemoryProvider(),
	entities: { Reader, SignInLink, Delivery },
	repositories: { Readers, Links, Deliveries },
	useCases: { SendLink },
	commands: { Entrance },
	services: {
		mail: smtpMail({ host: "smtp.example.com", from: "door@app.example" }),
	},
	delivery: { repository: Deliveries },
	jobs: { sendLink: { run: SendLink } },
});
```

The link is the page of `url` with the token after `#token=`. The page reads it and sends it with a POST, from the same site as the API so that the browser sends the cookie:

<!-- docs:code skip: the script of a page -->
```ts
const token = new URLSearchParams(location.hash.slice(1)).get("token");
history.replaceState(null, "", location.pathname);
// On a click, or at once: the link was opened by a browser that runs scripts.
await fetch("/auth/enter", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ token }),
});
```

- **The link works only in the browser that asked for it.** Asking on a computer and opening the link on a phone does not work, and neither does an email application that opens links in a browser of its own. Nothing turns this off: the cookie is what says that whoever opens the link is who asked for it. Say it on the page that asks for the email. A second request in the same browser takes the place of the first, for another email too. The cookie is `__Host-email-link`, `HttpOnly`, `Secure`, `SameSite=Strict`, for the whole host and for the life of the link. `Secure` cookies on `http://localhost` depend on the browser.
- **The answer does not say who has an account.** `emailLinkStart` reads no account: it makes the cookie and stores a job, for any email, so its status, body and time do not depend on one. That is why the job is required, and why there is no way to send within the call. The job has to run: `app.deliveries.start()`, or `drain()` ([Running them](deliveries.md#running-them)). `emailLinkSend` answers 401 to any caller but the job, so keep it out of your commands: register it in `useCases`.
- **A GET uses nothing.** The routes of `emailLinkStart` and `emailLinkFinish` are POST, with the input in the body. Any other method is refused at declaration, as is an input in the path or the query, and the `route` option of an output cannot change that (`InvalidOutputStage`). A mail scanner that opens the link loads the page, and the token, in the fragment of the URL, reaches no server.
- **A link is used once, and the last one asked for is the one that works.** The entity of the links must be [versioned](entities.md#versioned-entities): every write is of the version that was read, in one atomic write of the provider. Of several uses at once one signs in, using an old link leaves the newer one as it is, and an older request that ends late does not take the place of a newer link. `email` cannot be in the `change` list of that entity (`InvalidRecordDeclaration`). `emailLinkFinish` answers the same 401 (`UseCaseInvalidCredentials`) to a link that expired, was used, was replaced or was altered, and to one without its cookie, which stays unused.
- **The token is stored nowhere.** It is 32 random bytes of Web Crypto, made inside the job. The database has the SHA-256 of the token and of the cookie, and the payload of the job has the email and the digest of the cookie. When the mail service fails, the job fails with `EmailLinkNotSent`, which has the name of the error and its numeric code but not its message, since the message may quote the email: log the details in the mail service, without the text. A mail service that logs what it sends logs the token.
- **A job that fails tries again** with a new token, until the link would have expired. Then it ends and sends nothing.
- **`url` is configuration**, a text or the variable that holds it, and never the host of the request: `https`, or `http` for localhost.

| Option                    | Of              | Does                                                                                                                          |
| ------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `job`                     | start           | the job of the application that runs `emailLinkSend`                                                                          |
| `expiresIn`               | start           | the life of the link and of the cookie, in seconds: 900 by default, 3600 at most                                              |
| `attempts`                | start           | how many requests are answered in a window of time, see [Limiting attempts](#limiting-attempts)                               |
| `before`                  | start           | runs first (after `attempts`), with its `dependencies` and `throws`                                                           |
| `links`                   | send and finish | a repository of an entity with the plugin `emailLink`, `versioned: true` and no other required key                            |
| `verified`                | send and finish | the key that holds the proven email, see below                                                                                |
| `mail`, `url`             | send            | the mail service (any service with the `send` of `@afora/mail`) and the page                                                  |
| `from`, `subject`, `text` | send            | the message; `text` has `{link}` where the link goes                                                                          |
| `signUp`                  | send            | also sends to an email that has no account: give it with `create`                                                             |
| `token`, `sessions`, `as` | finish          | those of `login`                                                                                                              |
| `create`                  | finish          | `true` or `{ values }`: makes the entity of an email that has none, with that email, those values and nothing from the caller |

**Which accounts a link opens.** One that was deleted, softly too, counts as no account: no link opens it, and `create` makes no other for its email while its row is there. The `email` of the entity must be the `email` property, which trims and lowercases it, so an address has one spelling. That an account exists in the name of an email does not say that its owner has it: anyone may `register` with the email of another person and a password of their own, and wait for that person to sign in to it. So for an entity that keeps a password, or whose `email` is in its `change` list, `emailLinkSend` and `emailLinkFinish` need `verified`: an optional, `sensitive` key of the `email` property that holds the email its owner proved to have. A link opens the account only when that key equals its `email`. For any other account no email is sent, and the 401 is the same as for any link. The link does not mark the account as proven, nor change its password: your application does the first when it verifies an email.

afora only sees a password kept by the plugin `authenticatable` or in a key of a password property. If people get in by another credential of your own (a hash in a text key, a PIN, a passkey or an identity of another provider kept in another entity) and an account may be made before its email is proven, give `verified` too: nothing asks you for it.

<!-- docs:code continue -->
```ts
class Member extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		verifiedEmail: ctx.optional.email,
	})),
	{
		sensitive: ["verifiedEmail"], // never an input of update
		change: ["verifiedEmail"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const Members = repositoryOf({
	entity: Member,
	actions: ["findByEmail", "create", "update"],
});

export const Doors = commandOf({
	name: "Doors",
	useCases: (ctx) => ({
		register: ctx.register(Members, { omit: ["verifiedEmail"] }),
		finish: ctx.emailLinkFinish(Members, {
			links: Links,
			verified: "verifiedEmail",
			token: { secret: { env: "JWT_SECRET" } },
		}),
	}),
});
```

It holds the email and not a yes or no, so an account that changes its email is no longer proven. A `register` or a `create` of the entity that takes that key from its input is refused at declaration, whichever is declared first: leave it out with `omit`, or give it in `values` or `computed`. For a key that the entity [derives](records.md#derived-keys) from what the input gives, `omit` is not enough. `update` never takes it, since it is sensitive. The check sees the use cases declared in one process, over the same entity class. It does not see a public `create` deployed apart from the link use cases over the same database, nor one of another class stored in the same table: leave the key out of those yourself. A use case you write yourself is yours to check too. The option `create` of `emailLinkFinish` fills the key, and is refused for an entity that keeps a password, which nobody would have chosen: sign up with `register`.

**Limit the requests.** Without a limit, anyone can fill the mailbox of another person and your database with jobs. Give `emailLinkStart` the option [`attempts`](#limiting-attempts), by email and by address: every request counts, for any email, and the one past the limit is a 429 that stores no job. Asking for a link in the name of an email also replaces the one its owner just asked for: they ask again. The token itself needs no limit: it is too long to guess.

**What it does not do.** It has no tenant: a repository with a [`scope`](repositories.md#tenants) is refused at declaration, for the accounts and for the links. The entity of `links` cannot declare `expires`, because its row is used again by the next link of the email: remove old rows yourself, by `expiresAt`. A row has the email of whoever asked, when an email was sent. There is no HTML body and no code to type in place of the link.

### An identity provider

**Experimental.** People sign in with an account they already have at an identity provider, such as Google. Four standard use cases do it, by the authorization code flow of OpenID Connect:

1. **`oauthStart`** answers `{ url }`, the page of the provider, and sets a cookie in the browser.
2. The provider sends the browser back to `redirectUri`, **a page of yours**, with a `code` and a `state`.
3. **`oauthCallback`** takes both from that page, with the cookie, and answers `{ item, token, refreshToken? }`, as `login` does.

**`oauthLinkStart`** and **`oauthLink`** are the same two steps for a caller that is signed in, to add a provider to its account.

The tests run the flow against a provider of their own, not against Google or GitHub: try yours before you release.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";

class Reader extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.optional.email, plan: ctx.string })),
	{ name: "Reader", unique: ["email"] },
) {}
const Readers = repositoryOf({
	entity: Reader,
	actions: ["findById", "create", "delete"],
});

// One row for each account of a provider, and whose it is here.
class Identity extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Identity", plugins: (ctx) => [ctx.identity] },
) {}
const Identities = repositoryOf({
	entity: Identity,
	actions: ["findByIdentity", "create"],
});

const google = {
	issuer: "https://accounts.google.com",
	hosts: ["oauth2.googleapis.com", "www.googleapis.com"],
	clientId: { env: "GOOGLE_CLIENT_ID" },
	clientSecret: { env: "GOOGLE_CLIENT_SECRET" },
	redirectUri: "https://app.example/auth/google",
} as const;
const token = { secret: { env: "JWT_SECRET" } } as const;

const Entrance = commandOf({
	name: "Entrance",
	useCases: (ctx) => ({
		start: ctx.oauthStart(Readers, {
			provider: google,
			token,
			route: { method: "post", path: "/auth/google/start" },
			access: { public: true },
		}),
		finish: ctx.oauthCallback(Readers, {
			provider: google,
			identities: Identities,
			token,
			create: { values: { plan: "free" } },
			route: { method: "post", path: "/auth/google/finish" },
			access: { public: true },
		}),
	}),
});

export const App = applicationOf({
	name: "library",
	provider: inMemoryProvider(),
	entities: { Reader, Identity },
	repositories: { Readers, Identities },
	commands: { Entrance },
});
```

The page of `redirectUri` posts what it was given, from the same site as the API so that the browser sends the cookie:

<!-- docs:code skip: the script of a page -->
```ts
const given = Object.fromEntries(new URLSearchParams(location.search));
history.replaceState(null, "", location.pathname);
const { code, state, iss } = given;
await fetch("/auth/google/finish", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ code, state, iss }),
});
```

The provider:

| Key | What it is |
| --- | --- |
| `issuer` | the address of an OpenID Connect provider. Its configuration is read from `/.well-known/openid-configuration` |
| `hosts?` | the other hosts its addresses may be at. Those of another host than the issuer are refused without it, as Google needs above |
| `authorizationUrl`, `tokenUrl`, `userInfoUrl`, `subject` | in place of `issuer`, a provider with OAuth 2.0 alone. `subject` is the key of the user info with the id of the account, as `"id"` for GitHub: one that never changes, never a name or an email |
| `clientId`, `clientSecret?` | the id, or `{ env }`, and the name of the variable with the secret |
| `redirectUri` | your page, or `{ env }`. It is configuration, never the host of a request |
| `scopes?` | `["openid", "email"]` by default, and none without `issuer` |
| `allowLoopback?` | takes `http` addresses of this machine, for a test |

- **An account is who the provider says, never an email.** It is found by the pair of the issuer and the subject. An email that has an account here gives a 409, verified or not: whoever made that account may not be who reads the mailbox. The person signs in as before and links the provider with `oauthLinkStart` and `oauthLink`.
- **`create` makes an account for a person it does not know.** Without it they get a 401. It keeps the email only when the provider says that it is verified, and otherwise leaves it out, or answers 401 when the entity requires one. The provider gives nothing else: no scope, no role. `emailVerifiedAt` stays empty. `create` needs the actions `create` and `delete`, and an email of the email property that is `unique`. It is refused for an entity that keeps a password, for a token made from the email, with `deletion: "soft"`, since an account whose identity could not be stored is taken back, and with `verified`, since nothing would ever prove its email. When taking it back fails, the log has a warning, `account-not-taken-back`, with its id.
- **The account and its identity are two writes.** When the second fails, the account is taken back. When the process stops between them it stays, and that person gets a 409 at the next sign-in. A command with `transaction: true` stores both or neither, and holds its connection during the calls to the provider.
- **PKCE, `state` and `nonce` are always on,** and no option turns them off. The cookie is `__Host-oauth`, `HttpOnly`, `Secure`, `SameSite=Lax`, signed with the secret of `token`, for ten minutes and one provider. A browser has one flow at a time. A cookie that was copied can be sent again, but the code in it works once at the provider, so it gives nothing.
- **The ID token is checked whole:** its signature, with RS256 or ES256 and the keys of the issuer, `iss`, `aud`, `azp`, `exp`, `iat` and `nonce`, with a minute between clocks. A provider with OAuth 2.0 alone has none: who the person is comes from `userInfoUrl`.
- **A second factor is still asked for.** Give `factors` the same repository as `login`, and it answers the same challenge. Without it, the declaration is refused while another use case of the entity has one. `verified: true`, `sessions` and `device` are those of `login` too.
- **To link, the caller proves it is there.** `oauthLinkStart` takes `{ currentPassword }` when the entity is `Authenticatable`, and then needs `attempts`. The flow is of that account: another one cannot finish it, nor the same one after its password or email changed. An account of a provider that is of another account here gives a 409. When the entity is [`verifiable`](#a-verified-email), both answer 403 until its email is proven.
- **A password reset removes the providers of the account.** Whoever linked one while they had the account would otherwise keep it. `passwordResetFinish` takes `identities`, and is refused without it, or `oauthLink` and `oauthCallback` are, whichever is declared last. A link or a sign-in in progress meanwhile is refused too. When a link cannot be undone, the log has a warning, `identity-not-taken-back`, with the id of its row: delete it. `changePassword` keeps the providers, since the person is signed in: give it `identities` as well, of the same entity, to remove them. Both need the actions `findMany` and `delete` in that repository.
- **Run the reset in a command without a `transaction`.** Inside one, neither sees what the other has not stored yet, so a link that completes while the reset runs stays, and still signs in after it.
- **Two providers need a page each.** Two with the same `redirectUri`, however it is written, are refused for one entity, so that the code of one is never sent to the other. Pages given by `{ env }` are compared by the name of the variable, not by what it holds: check those yourself. `iss` is checked when the provider sends it.
- **A provider that fails is a 502,** `IdentityProviderFailed`, whose `reason` says what it did and never what it was sent. Each request to it takes at most 5 seconds and 256 KB, and follows no redirect. A configuration that could not be read is not asked for again for 5 seconds. Anyone may call `oauthStart`, so give its route [`limits`](#limiting-calls). In a command with a `transaction`, the connection is held meanwhile, so keep these in a command without one.
- **The routes are POST,** with the input in the body, so no code is in a URL of the API. The repository of the accounts has no `scope`, as a provider does not say a tenant.

**To unlink a provider,** delete its row of `identities`, for good: the repository cannot have `deletion: "soft"`, since a row that stays keeps the account of the provider taken. No standard use case does it. Write one that:

- deletes only a row whose `userId` is the caller;
- refuses to remove the last way in. An account with no password has only its providers, so keep one of them. One with a password can remove them all.

Declare an index on `userId`, which a reset asks by too. And [delete the identities with the account](#deleting-an-account).

### A forgotten password

**Experimental.** Three standard use cases let a person who forgot their password choose another, with a link sent to their email. They are made as those of [the sign-in link](#a-link-sent-by-email) are:

1. **`passwordResetStart`** takes `{ email }`, asks a [job](jobs.md) for the link and answers `{ done: true }`.
2. **`passwordResetSend`** is what that job runs. It makes the token, stores its digest and sends the link, when the email has an account. It also sends the notice of step 3.
3. **`passwordResetFinish`** takes `{ token, password }` from the page the link opens. It uses the link once, stores the new password, ends every session of the account and asks the job for a notice to the same address. It answers `{ done: true }` and no token: the person signs in with the new password.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { deliveriesOf, Delivery } from "@afora/core/experimental";
import { hono } from "@afora/hono";
import { Mail } from "@afora/mail";
import { smtpMail } from "@afora/mail/smtp";

class Person extends entityOf(
	blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
	{
		versioned: true, // no write in progress undoes a reset
		sensitive: ["sessionVersion"], // never an input of update
		change: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const People = repositoryOf({
	entity: Person,
	actions: ["findByEmail", "create", "patch"],
});

// One row for each account: its last link.
class ResetLink extends entityOf(
	blueprintOf(() => ({})),
	{ name: "ResetLink", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const ResetLinks = repositoryOf({
	entity: ResetLink,
	actions: ["findBySlot", "findByDigest", "create", "update"],
});

const SendReset = StdUseCases.context.passwordResetSend(People, {
	name: "SendReset",
	links: ResetLinks,
	mail: Mail,
	url: { env: "RESET_PAGE" }, // https://app.example/reset
});

const token = {
	secret: { env: "JWT_SECRET" },
	refresh: { expiresIn: 60 * 60 * 24 * 30 },
	versionFrom: "sessionVersion",
} as const;

const Accounts = commandOf({
	name: "Accounts",
	useCases: (ctx) => ({
		login: ctx.login(People, {
			token,
			route: { method: "post", path: "/login" },
			access: { public: true },
		}),
		startReset: ctx.passwordResetStart(People, {
			job: "sendReset",
			attempts: {
				max: 5,
				window: { minutes: 15 },
				by: ["email", "context.address"],
			},
			route: { method: "post", path: "/password/reset" },
			access: { public: true },
		}),
		finishReset: ctx.passwordResetFinish(People, {
			links: ResetLinks,
			token,
			job: "sendReset",
			route: { method: "post", path: "/password" },
			access: { public: true },
		}),
	}),
});

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "accounts",
	provider: inMemoryProvider(),
	entities: { Person, ResetLink, Delivery },
	repositories: { People, ResetLinks, Deliveries },
	useCases: { SendReset },
	commands: { Accounts },
	outputs: {
		Http: outputOf({
			name: "Http",
			commands: [Accounts],
			// The header your proxy writes, replacing what the caller sent.
			pipe: [hono({ context: { headers: { address: "x-real-ip" } } })],
		}),
	},
	services: {
		mail: smtpMail({ host: "smtp.example.com", from: "door@app.example" }),
	},
	delivery: { repository: Deliveries },
	jobs: { sendReset: { run: SendReset } },
});
```

The link is the page of `url` with the token after `#token=`, as in the sign-in link. The page reads it, asks for the new password and sends both with a POST.

- **The answer does not say who has an account.** `passwordResetStart` reads no account: it counts the attempt and stores a job, for any email. An account that was deleted, softly too, counts as none, and nothing is sent.
- **A link works once, for a short time, and only the last one asked for works.** The database has the SHA-256 of the token, and the job has only the email. Of several uses at once, one sets the password. A link that expired, was used, was replaced or was altered gets the same 401 (`UseCaseInvalidCredentials`). A password that breaks the rules is a 400, and leaves the link as it was.
- **A link is of one account, at the address it was sent to.** If the address of the account changed since, the link does nothing, even when the change comes while the link is used.
- **Every session opened before ends.** `token` is required, with `versionFrom`: the password and the new token version are stored in one write, so no refresh token issued before refreshes, those of [stored sessions](#sessions-per-device) included. A `login`, `refresh` or `emailLinkFinish` of the same entity whose refresh tokens carry another version, or none, is refused at declaration. An access token stays valid until it expires, unless the sink [checks it on each request](#checking-the-token-on-each-request).
- **The accounts of [identity providers](#an-identity-provider) that were linked are removed,** with `identities`, which is required when one signs in to the entity.
- **No other write undoes it.** The entity of the accounts must be [versioned](entities.md#versioned-entities): an `update` or a `changePassword` that read the account before the reset gets a 409 (`RepositoryConcurrencyConflict`), and does not put the old password back. The repository needs `patch` or `update`. An application that turns `versioned` on for accounts already stored adds [a nullable column](entities.md#turning-versioned-on-for-stored-rows).
- **Requests are limited.** `attempts` is required, by `"email"`: without it, anyone could fill the mailbox of another person. Add the address of the caller, as above ([Limiting attempts](#limiting-attempts)). Every request counts.
- **`url` is configuration**, a text or the variable that holds it, and never the host of the request.
- **When the mail service fails**, the job fails with `AccountEmailNotSent` and tries again with a new token, until the link would have expired.

| Option                          | Of               | Does                                                                                                             |
| ------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `job`                           | start and finish | the job of the application that runs `passwordResetSend`                                                         |
| `expiresIn`                     | start            | the life of the link, `{ minutes: 15 }` by default, from 1 minute to 1 hour                                      |
| `attempts`                      | start            | required: how many requests are answered in a window of time                                                     |
| `before`                        | start            | runs first (after `attempts`), with its `dependencies` and `throws`                                              |
| `links`                         | send and finish  | a repository of an entity with the plugin `accountLink`, `versioned: true` and no other required key             |
| `token`                         | finish           | the token options of `login`, or `{ versionFrom }`                                                               |
| `mail`, `url`                   | send             | the mail service (any service with the `send` of `@afora/mail`) and the page                                     |
| `from`, `subject`, `text`       | send             | the message; `text` has `{link}` where the link goes                                                             |
| `noticeSubject`, `noticeText`   | send             | the notice that the password changed, which has no link                                                          |

**What it does not do.** It has no tenant: a repository with a [`scope`](repositories.md#tenants) is refused at declaration. It does not end the API keys an account made. The entity of `links` cannot declare `expires`, because its row is used again by the next link of the account.

<!-- card: password-reset | keywords: forgot password, reset password, password reset, recover, recovery, forgotten, email, link, token | names: User=entity, ResetLink=entity, Users=repository, ResetLinks=repository, StartReset=useCase, SendReset=useCase, FinishReset=useCase -->
Give `login` and `refresh` the same `token.versionFrom`. The page of `url` posts the `token` after its `#`, with the new password.

```json afora:partial
{
	"entities": {
		"User": {
			"fields": { "sessionVersion": "integer" },
			"plugins": ["authenticatable"],
			"versioned": true,
			"sensitive": ["sessionVersion"],
			"change": ["sessionVersion"]
		},
		"ResetLink": {
			"fields": {},
			"plugins": ["accountLink"],
			"versioned": true
		}
	},
	"repositories": { "ResetLinks": { "entity": "ResetLink" } },
	"services": { "mail": { "import": "./mail.ts#mail" } },
	"delivery": {},
	"jobs": { "sendReset": { "run": "SendReset" } },
	"useCases": {
		"StartReset": {
			"generic": "passwordResetStart",
			"repository": "Users",
			"options": {
				"job": "sendReset",
				"attempts": {
					"max": 5,
					"window": { "minutes": 15 },
					"by": ["email", "context.address"]
				}
			},
			"access": { "public": true }
		},
		"SendReset": {
			"generic": "passwordResetSend",
			"repository": "Users",
			"options": {
				"links": "ResetLinks",
				"mail": "mail",
				"url": "https://app.example/reset"
			}
		},
		"FinishReset": {
			"generic": "passwordResetFinish",
			"repository": "Users",
			"options": {
				"links": "ResetLinks",
				"token": { "versionFrom": "sessionVersion" },
				"job": "sendReset"
			},
			"access": { "public": true }
		}
	}
}
```
<!-- /card -->

### A verified email

**Experimental.** An account made with `register` has an email nobody proved to have. The record plugin `verifiable` adds the optional key `emailVerifiedAt` and the getter `isEmailVerified`, and four standard use cases set it, with a link or a short code sent to the address:

1. **`emailVerifyStart`** takes `{ email }`, asks a [job](jobs.md) for the message and answers `{ done: true }`.
2. **`emailVerifySend`** is what that job runs. It makes the token, or the code, stores its digest and sends it, when the email has an account that is not verified yet.
3. **`emailVerifyFinish`** takes `{ token }` from the page the link opens, or `{ email, code }`, uses it once and answers `{ done: true }`. A code of `changeEmail` goes with the `id` of the account it moves: `{ id, email, code }`.
4. **`changeEmail`** takes `{ id, currentPassword, email }`. The account keeps its address until `emailVerifyFinish` gets what was sent to the new one, and a notice goes to the current one.

The plugin is a choice of each entity: `authenticatable` alone adds no key, so an application that does not ask for it has no migration to run. In one that does, the column is optional, and an account stored without it is not verified. `emailVerifyFinish` needs the entity to be [versioned](entities.md#versioned-entities) too, whose column may be [added as nullable](entities.md#turning-versioned-on-for-stored-rows).

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "@afora/core";
import { deliveriesOf, Delivery } from "@afora/core/experimental";
import { hono } from "@afora/hono";
import { Mail } from "@afora/mail";
import { smtpMail } from "@afora/mail/smtp";

class Reader extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Reader",
		versioned: true, // no write in progress puts the old address back
		plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
	},
) {}
const Readers = repositoryOf({
	entity: Reader,
	actions: ["findById", "findByEmail", "create", "patch"],
});

// One row for each account and purpose: its last link.
class EmailLink extends entityOf(
	blueprintOf(() => ({})),
	{ name: "EmailLink", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const EmailLinks = repositoryOf({
	entity: EmailLink,
	actions: ["findBySlot", "findByDigest", "create", "update"],
});

const SendVerification = StdUseCases.context.emailVerifySend(Readers, {
	name: "SendVerification",
	links: EmailLinks,
	mail: Mail,
	url: { env: "VERIFY_PAGE" }, // https://app.example/verify
});

const secret = { env: "JWT_SECRET" } as const;
const attempts = {
	max: 5,
	window: { minutes: 15 },
	by: ["email", "context.address"],
} as const;

class Subscribe extends useCaseOf({
	name: "Subscribe",
	blueprint: blueprintOf((ctx) => ({ plan: ctx.string })),
	response: blueprintOf((ctx) => ({ plan: ctx.string })),
	route: { method: "post", path: "/subscription" },
	access: { verified: true }, // 403 until the email is verified
	steps: [{ return: { plan: "$input.plan" } }],
}) {}

const Accounts = commandOf({
	name: "Accounts",
	useCases: (ctx) => ({
		register: ctx.register(Readers, {
			omit: ["emailVerifiedAt"],
			verify: { job: "sendVerification" },
			route: { method: "post", path: "/readers" },
			access: { public: true },
		}),
		login: ctx.login(Readers, {
			token: { secret },
			route: { method: "post", path: "/login" },
			access: { public: true },
		}),
		startVerification: ctx.emailVerifyStart(Readers, {
			job: "sendVerification",
			attempts,
			route: { method: "post", path: "/email/verification" },
			access: { public: true },
		}),
		finishVerification: ctx.emailVerifyFinish(Readers, {
			links: EmailLinks,
			route: { method: "post", path: "/email/verified" },
			access: { public: true },
		}),
		changeEmail: ctx.changeEmail(Readers, {
			job: "sendVerification",
			attempts,
			owner: { key: "id", context: "userId" },
			route: { method: "post", path: "/email" },
			access: { context: { userId: "subject" } },
		}),
		subscribe: Subscribe,
	}),
});

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "readers",
	provider: inMemoryProvider(),
	entities: { Reader, EmailLink, Delivery },
	repositories: { Readers, EmailLinks, Deliveries },
	useCases: { SendVerification },
	commands: { Accounts },
	outputs: {
		Http: outputOf({
			name: "Http",
			commands: [Accounts],
			pipe: [
				hono({
					auth: { jwt: { secret }, verified: { repository: "Readers" } },
					// The header your proxy writes, replacing what the caller sent.
					context: { headers: { address: "x-real-ip" } },
				}),
			],
		}),
	},
	services: {
		mail: smtpMail({ host: "smtp.example.com", from: "door@app.example" }),
	},
	delivery: { repository: Deliveries },
	jobs: { sendVerification: { run: SendVerification } },
});
```

**`access: { verified: true }`** is for a caller whose email is verified. Any other gets a 403, `EmailNotVerified`, a name of its own, so that a client can offer to send the link again. It is checked after the scopes and the owner, and is in the OpenAPI document, in `describe()` and in `afora.json`.

- **The sink says who is verified.** `auth.verified: { repository }` of an HTTP sink names the repository of the accounts, as [`auth.check`](#checking-the-token-on-each-request) does. It reads the account of the caller on each request of an operation that asks, and of no other, so a verification counts at once, with the same token.
- **It fails closed.** An output that serves such an operation is refused when it is built if nothing says who is verified, or if the entity named lacks the plugin. An account that is gone, a caller with an [API key](#api-keys) and one that nobody vouches for are not verified. An `authenticator` of yours may say it with `emailVerified: true` in the principal; with `auth.verified`, what is stored decides. `mcpTools` has no `auth.verified`: say it in an authenticator.
- **`login` with `verified: true`** refuses an account with the same 403 until it is verified, and only once the password matched, so it tells nothing to anyone else.

What the link and the code hold to:

- **The answer does not say who has an account.** `emailVerifyStart` reads no account, as the [reset](#a-forgotten-password) does. `changeEmail` answers the same when another account has the new address: the job sends nothing there.
- **Each works once, for a limited time, and only the last one asked for works.** The database has the SHA-256 of the token or of the code, and no job, log or span has either. A link of a verification does nothing in a change nor in a reset. The refusal is always the same 401 (`UseCaseInvalidCredentials`).
- **What changed since ends them.** The link of a verification is of the address it was sent to. That of a change ends when the address or the password of the account changes from what they were when it was asked for: whoever did not ask for the change cancels it with a new password, set by `changePassword` or by a [reset](#a-forgotten-password), also before its message was sent. The notice to the current address names both. When `changePassword` answers 429, the reset by email still works, and cancels the change.
- **On DynamoDB, give the repository `update`.** A `patch` there cannot change a unique key, and the email is one. With both actions, a change of address is written by `update`.
- **The new address is compared again when it is written.** If another account took it meanwhile, the change is refused and the old address stays.
- **No other write undoes it.** An `update` or a `changePassword` that read the account before gets a 409 (`RepositoryConcurrencyConflict`), and does not put the old address back.
- **`changeEmail` counts wrong passwords by account.** They count whatever the new address is, with the same `max` and `window` as its requests. A right password is not counted. Its `max` is 10 at most, in 15 minutes at least, since each request may send a code.
- **A code is short, so its tries are few.** With `code: true` in `emailVerifySend` and in `emailVerifyFinish`, the message has six digits. `emailVerifyFinish` then needs `attempts` by `"email"`, with a `max` of 10 at most and a `window` of 15 minutes at least, and a code lives an hour at most. A try is compared with the code of one account, however many asked for the same address. A code has a million values, so `max: 5` in 15 minutes gives whoever keeps guessing at one address at most about 1 chance in 2,100 in a day, and 10 give twice that. Prefer the link where you can: its token cannot be guessed. And whoever knows an address can use up its tries: the codes of that address are then refused with a 429 until the window ends, also the right one. A link takes no `attempts`, so nobody can block it.
- **A code needs a counter that all instances share.** The default one is [in the memory of each process](#limiting-attempts), so with N instances N times as many codes can be tried. And six digits have a million values: whoever can read the database can find a code from its digest while it lives, which they cannot do with the token of a link.
- **Only these use cases write the key.** An input that takes `emailVerifiedAt` is refused at declaration: leave it out with `omit`. So is an entity with `email` in its `change`, whose address an update could replace. A method of yours that sets `email` must clear `emailVerifiedAt` too.

| Option                         | Of                      | Does                                                                                                                                        |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify: { job, expiresIn? }`  | `register`              | asks for the link of the new account                                                                                                        |
| `verified: true`               | `login`                 | refuses an account whose email is not verified                                                                                              |
| `job`                          | start and `changeEmail` | the job of the application that runs `emailVerifySend`                                                                                      |
| `expiresIn`                    | start and `changeEmail` | the life of the link: `{ days: 1 }` by default and 7 days at most for a verification, `{ hours: 1 }` and 1 day at most for a change          |
| `attempts`                     | start, `changeEmail`, and finish with `code` | required, by `"email"`: how many requests, or tries, are answered in a window of time                                  |
| `owner`                        | `changeEmail`           | required, `{ key: "id", context }`: the account is the caller                                                                                         |
| `links`                        | send and finish         | a repository of an entity with the plugin `accountLink`, `versioned: true` and no other required key; the one of a reset will do             |
| `code: true`                   | send and finish         | six digits in place of the link                                                                                                             |
| `mail`, `url`                  | send                    | the mail service and the page, which `code` does not take                                                                                   |
| `from`, `subject`, `text`      | send                    | the message; `text` has `{link}`, or `{code}`, where it goes                                                                                |
| `noticeSubject`, `noticeText`  | send                    | the notice to the current address, which opens nothing                                                                                      |

**What it does not do.** It says who reads the mailbox, not who made the account. Someone can register with the address of another person, who then opens the link: the account is verified, and whoever made it still has its password. Say in the message that an account they did not make must not be confirmed, and let its owner [reset the password](#a-forgotten-password), which ends the sessions opened before. It has no tenant: a repository with a [`scope`](repositories.md#tenants) is refused at declaration. Neither a [link to sign in](#a-link-sent-by-email) nor a reset marks the email as verified. A change of email ends [no session](#the-sessions-of-a-caller).

<!-- card: verified-email | keywords: verify email, verified, confirm email, confirmation, emailVerifiedAt, code, change email, new email, activation, EmailNotVerified, 403 | names: User=entity, Link=entity, Users=repository, Links=repository, Register=useCase, StartVerify=useCase, SendVerify=useCase, FinishVerify=useCase -->
A sink that serves `"access": { "verified": true }` needs `"auth": { "verified": { "repository": "Users" } }` beside its `jwt`. The page of `url` posts the `token` after its `#`. `changeEmail` takes a `job` too.

```json afora:partial
{
	"entities": {
		"User": {
			"fields": {},
			"plugins": ["authenticatable", "verifiable"],
			"versioned": true
		},
		"Link": {
			"fields": {},
			"plugins": ["accountLink"],
			"versioned": true
		}
	},
	"repositories": { "Links": { "entity": "Link" } },
	"services": { "mail": { "import": "./mail.ts#mail" } },
	"delivery": {},
	"jobs": { "sendVerify": { "run": "SendVerify" } },
	"useCases": {
		"Register": {
			"generic": "register",
			"repository": "Users",
			"options": {
				"omit": ["emailVerifiedAt"],
				"verify": { "job": "sendVerify" }
			},
			"access": { "public": true }
		},
		"StartVerify": {
			"generic": "emailVerifyStart",
			"repository": "Users",
			"options": {
				"job": "sendVerify",
				"attempts": {
					"max": 5,
					"window": { "minutes": 15 },
					"by": ["email", "context.address"]
				}
			},
			"access": { "public": true }
		},
		"SendVerify": {
			"generic": "emailVerifySend",
			"repository": "Users",
			"options": {
				"links": "Links",
				"mail": "mail",
				"url": "https://app.example/verify"
			}
		},
		"FinishVerify": {
			"generic": "emailVerifyFinish",
			"repository": "Users",
			"options": { "links": "Links" },
			"access": { "public": true }
		}
	}
}
```
<!-- /card -->

### A second factor

**Experimental.** An account can ask for a code besides its password: the six digits an authenticator app shows, which change every 30 seconds (TOTP, RFC 6238). With it on, the password alone signs nobody in.

1. **`totpStart`** takes `{ id, currentPassword }` and answers `{ secret, uri }`: the secret, and the `otpauth://` address to show as a QR code. It changes nothing yet.
2. **`totpConfirm`** takes `{ id, code }`, a first code of that secret, within 15 minutes. The second factor is on, and the answer is `{ recoveryCodes }`: ten codes for whoever loses the app. They are shown once.
3. **`login`** answers `{ challenge }` to an account that has it on, and nothing else: no account, no token, no session.
4. **`loginVerify`** takes `{ challenge, code }`, with a code of the app or a recovery code, and answers what `login` answers to the others.

`totpRecovery` gives ten new recovery codes in place of the ones before, and `totpStop` turns the second factor off. Both take `{ id, currentPassword, code }`.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";

class Client extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
const Clients = repositoryOf({
	entity: Client,
	provider: inMemoryProvider(),
	actions: ["findById", "findByEmail"],
});

// One row for each account: its own table, so no account gets a column.
class Factor extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Factor", versioned: true, plugins: (ctx) => [ctx.secondFactor] },
) {}
const Factors = repositoryOf({
	entity: Factor,
	provider: inMemoryProvider(),
	actions: ["findBySubject", "findByChallenge", "create", "update"],
});

const token = { secret: { env: "JWT_SECRET" } } as const;
const attempts = { max: 5, window: { minutes: 15 } } as const;
const mine = {
	factors: Factors,
	attempts,
	owner: { key: "id", context: "userId" },
	access: { context: { userId: "subject" } },
} as const;

export const SignIn = commandOf({
	name: "SignIn",
	useCases: (ctx) => ({
		login: ctx.login(Clients, {
			token,
			factors: Factors,
			route: { method: "post", path: "/login" },
			access: { public: true },
		}),
		verify: ctx.loginVerify(Clients, {
			token,
			factors: Factors,
			attempts,
			route: { method: "post", path: "/login/verify" },
			access: { public: true },
		}),
		start: ctx.totpStart(Clients, {
			...mine,
			issuer: "Acme", // the name the app shows
			route: { method: "post", path: "/factor" },
		}),
		confirm: ctx.totpConfirm(Clients, {
			...mine,
			route: { method: "post", path: "/factor/confirm" },
		}),
		codes: ctx.totpRecovery(Clients, {
			...mine,
			route: { method: "post", path: "/factor/codes" },
		}),
		stop: ctx.totpStop(Clients, {
			...mine,
			route: { method: "post", path: "/factor/stop" },
		}),
	}),
});
```

**Encrypt the secret.** It has to be read to check a code, so it cannot be a digest. It is `sensitive`: no response, log, trace or `describe()` shows it. But whoever reads the table of the factors, or a backup of it, can make codes, and then needs only the password. List both of its keys in the [`encrypted`](entities.md#encrypted-keys) (experimental) of the entity, and give the application an [encryption key](runtime.md#the-cipher):

```ts
import { blueprintOf, entityOf } from "@afora/core";

export class Factor extends entityOf(blueprintOf(() => ({})), {
	name: "Factor",
	versioned: true,
	plugins: (ctx) => [ctx.secondFactor],
	encrypted: ["secret", "pending"], // the one in use, and the one that waits for its first code
}) {}
```

Without it the secrets are stored as they are, as before: the plugin does not ask for a key an application may not have. For a table that has rows, add `acceptPlain: ["secret", "pending"]` until [`app.migrate`](entities.md#a-table-that-already-has-the-values-in-clear) has encrypted them. The recovery codes and the challenge are stored as digests only.

- **A challenge is not a token.** No `access` nor `refresh` takes it. It lives five minutes, works once, and a newer login of the account replaces it. A new password, a new email, a new token version (`token.versionFrom`) and turning the second factor off all cancel it.
- **A code works once,** and the one of the step before or after is taken too, for a clock that is off by up to 30 seconds. A recovery code works once. Of two calls at the same moment with the same code or challenge, one is accepted: the entity of the factors must be [versioned](entities.md#versioned-entities).
- **`attempts` is required,** `{ max, window }`, 10 at most in 15 minutes at least. Take `max: 5`: a code has a million values and three are taken at a time, so 5 tries in 15 minutes give whoever has the password about 1 chance in 700 in a day, and 10 give twice that. A person rarely mistypes five times. Wrong codes are counted by account, in one count for all the use cases that also ask for the password. Only who gave the password reaches it, so a stranger cannot lock the owner out. Someone who has the password can: they use up the tries, and the owner gets a 429 too. A new password stops them from getting other challenges, but the count runs until its window ends. Wrong passwords given to `totpStart`, `totpStop` and `totpRecovery` have a count of their own. The default counter is [in the memory of each process](#limiting-attempts): give a shared one to several instances.
- **Many sign-ins of one account at the same moment** write the same row, one after the other. One that never gets its turn is a 409 (`RepositoryConcurrencyConflict`): send it again.
- **Every refusal of `loginVerify` is the same 401,** `UseCaseInvalidCredentials`: a challenge that ended, a wrong code and a used one are not told apart. Past `max` it is a 429.
- **Changing the app** is `totpStart` again, with a `code` of the second factor that is on, or a recovery code. The one before works until `totpConfirm` takes a code of the new one, which also replaces the recovery codes.
- **`totpStart` keeps nothing for a new password.** A secret asked for with the password before cannot be confirmed after it changes.
- **The answer of `login` has optional keys.** With `factors`, its type and its OpenAPI schema have every key optional, and `challenge`. A client looks at `challenge` first. A route that sets cookies from `token` or `refreshToken` sets none when there is only a challenge: put them in the route of `loginVerify` too.

**Every way in asks for it.** A use case that signs in to the same entity without `factors` is refused at declaration, whichever is declared first. That sees the use cases of one process only: a second service that signs in to the same accounts needs `factors` too, over the same table. Two entities of accounts need an entity of factors each, with a table of its own: two repositories of one entity are refused.

| Use case                             | With the second factor on                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `login`, `emailLinkFinish`           | answer a challenge: a mailbox is one factor, as a password is                                              |
| `passwordResetFinish`                | sets the password, gives no session and leaves the second factor on: the next login asks for it            |
| `refresh`                            | goes on with a session that already passed, and asks for nothing                                           |
| `register`                           | gives no token, and a new account has no second factor                                                     |
| `apiKeyCreate`                       | is called by someone signed in, and asks for nothing. A key works on its own until it is revoked           |
| One of yours, or `jwtOf`             | is yours to guard: afora does not know that it signs someone in                                            |

- **Sessions opened before it was on stay open.** End them with [`sessionRevokeAll`](#the-sessions-of-a-caller) and `keepCurrent`, once `totpConfirm` answers.
- **Someone who lost the app and the recovery codes** needs a person: delete their row of the factors with a use case of your own, after you know who they are. The next login then asks for the password only.
- **Someone who has only the password can turn it on** for an account that has it off, and then the owner is asked for codes they do not have. A reset by email leaves it on by design: otherwise a mailbox would be enough to pass it by. So tell the owner of each change, by email, with what to do if it was not them.

**Telling the owner.** Let the entity of the factors raise an event when `confirmedAt` changes: it does when the second factor is turned on, replaced or turned off, and never at a sign-in. A [subscription](subscriptions.md) then sends the message:

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	type RecordEffects,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";

class Client extends entityOf(
	blueprintOf(() => ({})),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
class Factor extends entityOf(
	blueprintOf(() => ({})),
	{
		versioned: true,
		plugins: (ctx) => [ctx.secondFactor],
		emits: () => [FactorChanged],
	},
) {
	protected override onSet(): RecordEffects<Factor> {
		return { confirmedAt: () => this.emit(FactorChanged) };
	}
}
const FactorChanged: EventDefinition = eventOf("changed", Factor);

const Clients = repositoryOf({ entity: Client, actions: ["findById"] });
const Factors = repositoryOf({
	entity: Factor,
	actions: ["findBySubject", "create", "update"],
});
const Deliveries = deliveriesOf();
const Mail = serviceOf<{
	send(message: { to: string; subject: string; text: string }): Promise<unknown>;
}>("mail");

class TellOwner extends useCaseOf({
	name: "TellOwner",
	blueprint: blueprintOf((ctx) => ({
		clientId: ctx.id,
		confirmedAt: ctx.optional.dateTime, // absent when it was turned off
	})),
	response: blueprintOf((ctx) => ({ done: ctx.boolean })),
	dependencies: { clients: Clients, mail: Mail },
}) {
	override async execute({
		clients = this.dependencies.clients,
		mail = this.dependencies.mail,
	} = {}) {
		const client = await clients.findById(this.input.clientId);
		const state = this.input.confirmedAt ? "on" : "off";
		await (client &&
			mail.send({
				to: client.email,
				subject: "Your second factor changed",
				text: `The second factor of your account is now ${state}. If this was not you, write to us.`,
			}));
		return { done: true };
	}
}

const mine = {
	factors: Factors,
	attempts: { max: 5, window: { minutes: 15 } },
	owner: { key: "id", context: "userId" },
} as const;
const Security = commandOf({
	name: "Security",
	transaction: true, // the change and its event are stored together
	useCases: (ctx) => ({
		start: ctx.totpStart(Clients, { ...mine, issuer: "Acme" }),
		confirm: ctx.totpConfirm(Clients, mine),
		stop: ctx.totpStop(Clients, mine),
	}),
});

export const App = applicationOf({
	name: "acme",
	provider: inMemoryProvider(),
	entities: { Client, Factor, Delivery },
	repositories: { Clients, Factors, Deliveries },
	commands: {
		Security, // the login goes here too: it writes the factors
		Notices: commandOf({ name: "Notices", useCases: { tell: TellOwner } }),
	},
	services: { mail: () => ({ send: async () => {} }) },
	delivery: { repository: Deliveries },
	subscriptions: {
		tellOfFactor: {
			on: "Factor.changed",
			run: "Notices.tell",
			input: {
				clientId: "$event.subject",
				confirmedAt: "$event.confirmedAt",
			},
		},
	},
});
```

Every command that writes the factors needs `transaction: true` for it, `login` included. The message goes at least once. New recovery codes raise no event, and `afora.json` has no way to raise one for a change of a single key.

#### Asking for it on an operation

**Experimental.** `access: { secondFactor: true }` is for an operation that a password alone should not reach: paying out, exporting the data of a company, changing who may sign in. A caller who signed in without a second factor gets a 403, `SecondFactorRequired`, a name of its own, so that a client can ask them to sign in again with a code, or to turn the factor on. It combines with the other options, all of which must hold; it is checked after the scopes and the owner and before `verified`, is in the OpenAPI document, in `describe()` and in `afora.json`, and `public: true` does not take it.

The token says it. `loginVerify` signs the access token, and the refresh token when there is one, with the claim `afora_sf: true`, and the principal then has `secondFactor: true`. A claim of your own cannot say it.

| Way in                                          | Its tokens say a second factor was used                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `login`                                         | no: with the factor on it answers only a challenge, and with it off none was asked |
| `loginVerify`                                   | yes, with a code of the app or a recovery code, with or without `sessions`           |
| `refresh`                                       | what the refresh token it takes says                                                 |
| `emailLinkFinish`, `oauthCallback`              | no, as `login`: the challenge they answer goes to `loginVerify`                      |
| `register`, `passwordResetFinish`               | they give no token                                                                   |
| `totpConfirm` and the others of a session open  | they give no token: the session stays as it was made                                 |
| An [API key](#api-keys)                         | no: a key is refused                                                                 |
| `jwtOf().sign`, or an `authenticator` of yours  | what you say (`secondFactor: true`), which is yours to guard                         |

- **A session made before 27.2.0-beta.8 counts as made without one,** as does a refresh token signed by an older process. Whoever had such a session signs in again to reach these operations. Nothing has to be migrated.
- **A refresh keeps the mark,** and never adds it: a session made without a second factor stays without it, one opened before the factor was turned on included.
- **The mark says what happened at the sign-in.** Turning the factor off, or replacing it, keeps the mark of the sessions already open until they end. With `sessions`, [`sessionRevokeAll`](#the-sessions-of-a-caller) ends their refresh; with `token.versionFrom`, so does a `logout` or a new password. Access tokens already issued keep the mark until they expire (with `token.versionFrom` and `auth.check`, a sink refuses them sooner). Without either, turning the factor off or replacing it ends no session (deleting the account still stops its refresh), so use one of the two where this matters.
- **It does not say that the owner set the factor up.** Who has only the password of an account with the factor off can turn it on and then pass. To rule that out, require the factor from the start, by a process of your own, and tell the owner of each change (below).
- **Passkeys are not part of it.** A sign-in with one is not marked.
- **Where it is checked.** Every [operation](outputs.md) asks for it, whatever the sink, as do the stage streams and the streams of `sse`, and [`retrieverOf`](rag.md#security-of-the-retriever) run as a dependency. A [queue message](queue-messages.md) is not someone who typed a code, so an operation that asks cannot be run by one and the declaration is refused. Jobs, schedules, calls in process and a use case run as a dependency of another check no `access`, this one included.

**What it does not do.** It has no tenant: the repository of the factors cannot have a [`scope`](repositories.md#tenants), nor its entity `expires`, since a row that is not found would sign in without the code. Deleting an account leaves its row: [delete it with the account](#deleting-an-account). Passkeys are not covered.

<!-- card: second-factor | keywords: second factor, two factor, 2fa, mfa, totp, authenticator app, recovery codes, otpauth, qr code | names: Factor=entity, Users=repository, Factors=repository, Login=useCase, LoginVerify=useCase, StartFactor=useCase, ConfirmFactor=useCase -->
`login` answers `{ challenge }` alone when it is on; `loginVerify` takes it with a `code`. `totpStop` and `totpRecovery` take the options of `totpConfirm`.

```json afora:partial
{
	"entities": {
		"Factor": {
			"fields": {},
			"plugins": ["secondFactor"],
			"versioned": true
		}
	},
	"repositories": { "Factors": { "entity": "Factor" } },
	"useCases": {
		"Login": {
			"generic": "login",
			"repository": "Users",
			"options": {
				"token": { "secret": { "env": "JWT_SECRET" } },
				"factors": "Factors"
			},
			"access": { "public": true }
		},
		"LoginVerify": {
			"generic": "loginVerify",
			"repository": "Users",
			"options": {
				"token": { "secret": { "env": "JWT_SECRET" } },
				"factors": "Factors",
				"attempts": { "max": 5, "window": { "minutes": 15 } }
			},
			"access": { "public": true }
		},
		"StartFactor": {
			"generic": "totpStart",
			"repository": "Users",
			"options": {
				"factors": "Factors",
				"attempts": { "max": 5, "window": { "minutes": 15 } },
				"owner": { "key": "id", "context": "userId" },
				"issuer": "Acme"
			},
			"access": { "context": { "userId": "subject" } }
		},
		"ConfirmFactor": {
			"generic": "totpConfirm",
			"repository": "Users",
			"options": {
				"factors": "Factors",
				"attempts": { "max": 5, "window": { "minutes": 15 } },
				"owner": { "key": "id", "context": "userId" }
			},
			"access": { "context": { "userId": "subject" } }
		}
	}
}
```
<!-- /card -->

### Limiting attempts

**Experimental.** `login`, `emailLinkStart`, `passwordResetStart`, `emailVerifyStart`, `changeEmail` and an `emailVerifyFinish` of codes take `attempts`: how many a caller may make in a window of time. `changePassword` takes one [of its own](#wrong-passwords-of-an-account). Past it the answer is a 429, `UseCaseLimitReached`, until the window ends.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { hono } from "@afora/hono";

class Customer extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Customer",
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const Customers = repositoryOf({
	entity: Customer,
	actions: ["findByEmail", "create"],
	provider: inMemoryProvider(),
});

const SignIn = commandOf({
	name: "SignIn",
	useCases: (ctx) => ({
		login: ctx.login(Customers, {
			attempts: {
				max: 5,
				window: { minutes: 15 },
				by: ["email", "context.address"],
			},
			route: { method: "post", path: "/login" },
			access: { public: true },
		}),
	}),
});

export const Store = applicationOf({
	name: "store",
	entities: { Customer },
	repositories: { Customers },
	commands: { SignIn },
	outputs: {
		Http: outputOf({
			name: "Http",
			commands: [SignIn],
			// The header your proxy writes, replacing what the caller sent.
			pipe: [hono({ context: { headers: { address: "x-real-ip" } } })],
		}),
	},
});
```

| Key      | Is                                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| `max`    | how many are answered in a window, for each thing in `by`                                                             |
| `window` | how long the window lasts, from its first attempt: `{ days, hours, minutes, seconds }`, 1 second to 366 days          |
| `by`     | what is counted: `"email"`, `"context.<key>"`, or a list. There is no default, because each choice has a cost (below) |

- **A limit by email alone lets someone lock out another person.** Whoever knows an email can use up its attempts, and its owner gets the 429 too, even with the right password. A limit by address alone does not stop guesses at one account from many addresses. Use both, and leave another way in, such as a link by email.
- **The address comes from a context key you name.** afora does not guess it from a header, because a caller can send any header. The use case declares the key as a required `text`, and the output fills it: `context: { headers: { address: "x-real-ip" } }` for a header that your proxy always writes, or `variables` for a value that a middleware set. Do not name a header that reaches your server as the caller sent it, `X-Forwarded-For` included: each request would bring a new address. A call without the key, or with a blank one, is a 400, and is never counted with others. One person may hold many IPv6 addresses: give the /64 prefix instead.
- **The answer does not say who has an account.** An attempt is counted before the account is read. A blocked email gets the same 429 with or without an account, and no password is checked. The email is counted trimmed and in lower case, and per tenant when the repository has a [`scope`](repositories.md#tenants).
- **A sign-in that succeeds forgives.** The count of its email starts again, and the attempt is taken back from the count of the address. The address does not start again: whoever has an account would sign in to it between two guesses. In `emailLinkStart` and `passwordResetStart` every request counts.
- **Attempts at the same time cannot pass `max`.** Each is counted before its password is checked. So with `max: 5`, five that are still being checked refuse a sixth, even a right one.
- **The window is fixed.** It starts at the first attempt, and refused ones do not extend it. Around the end of a window, up to twice `max` can pass in a short time.
- **One `max` for each thing in `by`.** For a looser limit by address, beside this one, add [`limits`](#limiting-calls), which counts every call: `limits: [{ max: 50, per: "context.address", window: { minutes: 15 } }]`.
- **Each use case counts on its own.** The attempts of a `login` are not those of a `changePassword`.

The answer has the header `Retry-After`, and the body the same number, for the callers that have no headers (MCP tools and WebSocket). A client made by `clientOf` throws `UseCaseLimitReached`, with `code` and `retryAfter` in its `details`:

```json
{
	"type": "urn:afora:exception:UseCaseLimitReached",
	"title": "UseCaseLimitReached",
	"status": 429,
	"detail": "Too many calls: try again later.",
	"layer": "use-case",
	"code": "too_many_attempts",
	"retryAfter": 540
}
```

**Where the counts live.** By default, in the memory of the process: each application has its own counter, of 50,000 keys at most (`memoryCounter({ maxKeys })`), that forgets the windows that ended. When it is full it forgets the lowest counts first, so under a flood of new keys a small `max` can be lost: its counts never grow above the others. A store with room for every key does not have this. A restart starts the counts again, and with several instances, or on a platform that starts many, each counts on its own, so the limit is that many times looser. Give those one counter they share, with `configure({ counter })`, the `runtime` of the application or `withRuntime` ([Runtime](runtime.md#the-counter-of-limits)). It is code, and not in `afora.json`, as the hasher is. Over Redis, with any client that runs a script:

<!-- docs:code continue -->
```ts
import { configure } from "@afora/core";
import type { LimitCounter } from "@afora/core/experimental";

// Your client, e.g. (script, key, args) => redis.eval(script, 1, key, ...args).
declare function run(
	script: string,
	key: string,
	args: readonly number[],
): Promise<unknown>;

const ADD = `
	local count = redis.call("INCR", KEYS[1])
	if redis.call("PTTL", KEYS[1]) < 0 then
		redis.call("PEXPIRE", KEYS[1], ARGV[1])
	end
	return { count, redis.call("PTTL", KEYS[1]) }`;
// Not in a window that ends later: another one, which did not count it.
const UNDO = `
	if tonumber(redis.call("GET", KEYS[1]) or "0") > 0
		and redis.call("PTTL", KEYS[1]) <= tonumber(ARGV[1]) + 500 then
		redis.call("DECR", KEYS[1])
	end`;

// A prefix per application, for two of the same name or without one.
const keyOf = (key: string) => `store:${key}`;

const counter: LimitCounter = {
	add: async (key, windowMs) => {
		const [count, left] = (await run(ADD, keyOf(key), [
			Math.ceil(windowMs),
		])) as [number, number];
		return { count, resetsAt: Date.now() + left };
	},
	undo: (key, resetsAt) => run(UNDO, keyOf(key), [resetsAt - Date.now()]),
	reset: (key) => run(`redis.call("DEL", KEYS[1])`, keyOf(key), []),
};

configure({ counter });
```

- **`add` is one atomic operation.** Reading a count and writing it back lets attempts made at the same time pass. `limitCounterContract` of `@afora/core/experimental` checks a counter in your test runner: `limitCounterContract({ describe, it, expect }, () => counter)`.
- **Applications of different names count apart in a shared counter:** the name is in every key. Two of the same name, and outputs served without `applicationOf`, are one to it, so a sign-in in one would forgive the attempts at the other: give each a prefix of its own in the counter, as `keyOf` does above.
- **It does not write in the transaction of the command.** A refused attempt rolls that back, and its count has to stay. A counter over your database uses a connection of its own.
- **A key holds no email and no address,** only a SHA-256 of them. That keeps them out of the store and its logs, but it is not a secret: whoever reads the store can check whether an email they already have is there.

**When the counter fails, the attempt is refused.** The answer is a 500 that does not say why, and no password is checked: otherwise whoever can overload the store could turn the limit off. While the store is down nobody signs in. To choose the opposite, catch the error in your own `add` and answer `{ count: 0, resetsAt: Date.now() }`. After a right password the sign-in goes on: when the count cannot be forgiven, the warning `attempts-not-settled` is logged and the count stays until its window ends.

In `afora.json`, `attempts` is written the same in `options`: `"attempts": { "max": 5, "window": { "minutes": 15 }, "by": ["email", "context.address"] }`.

#### Wrong passwords of an account

`changePassword` asks a caller who signed in for the current password. With `attempts: { max, window }`, and no `by`, it counts the wrong ones by account, whoever gives them, and answers the 429 past `max`. It then needs `owner`: the id comes from the input, and without it anyone who may call the use case could use up the attempts of someone else.

```json
{
	"generic": "changePassword",
	"repository": "Customers",
	"options": {
		"owner": { "key": "id", "context": "userId" },
		"attempts": { "max": 5, "window": { "minutes": 15 } }
	},
	"access": { "context": { "userId": "subject" } }
}
```

An attempt is counted before the password is checked and taken back when it is right, so a right one costs nothing. Without the option nothing is counted. `changeEmail` always counts them, with the `max` and the `window` of its own `attempts`, and always needs `owner`. Whoever holds an access token of the account can still use them up: its owner then sets a new password with a [reset by email](#a-forgotten-password).

### Checking the token on each request

**Experimental.** An access token is verified by its signature only. To refuse it as soon as its version changes, give the HTTP sink `auth.check`, with the name of the repository of the entity and the key of its token version (the `token.versionFrom` of `login`):

```json
{
	"auth": {
		"jwt": { "secret": { "env": "JWT_SECRET" }, "issuer": "blog" },
		"check": { "repository": "Members", "versionFrom": "sessionVersion" }
	}
}
```

- **On each request with a token**, after the signature, the sink reads the entity the token was issued for (`findById` of its subject) and answers 401 (`Unauthenticated`) when it is gone, when its version is not the one the token carries in `ver`, or when the token carries none. A logout everywhere, a password change or a role taken away then stops the access tokens issued before on the next request, not when they expire.
- **The repository is named.** The options are JSON, so `repository` is the name the application registers the repository under: an output served by an application (`app.outputs.Api.build()`) reads that repository, bound to the provider of the application. Outside an application, give it in the hooks of the sink, `hono(options, { repositories: { Members } })` (the other HTTP sinks take the same hook), which also comes first inside one. A name found in neither throws `InvalidOutputStage` when the output is built.
- **It fails closed and says nothing.** An error of the read (the database is down, say) answers 401 too, with no word of the cause. A request with no token never reads the repository.
- **Its repository cannot have a [`scope`](repositories.md#tenants).** The check reads before the call has a tenant, so every token would be refused: register another repository of the entity, without a scope, and name it.
- **It does not read the sessions.** One ended by [`logout` or `sessionRevoke`](#the-sessions-of-a-caller) keeps its access token until it expires.
- **It costs one read per request**, which short-lived access tokens exist to avoid: give it where a change must take effect at once. Without `auth.check` nothing is read. `mcpTools` refuses the option; check the token in an `authenticator` hook there.

## API keys

**Experimental.** An API key lets a program call your API: a script, a build, the server of a customer. Two standard use cases make and end them, over an entity of yours with the record plugin `apiKey`, and `auth.apiKey` of an HTTP sink takes them, alone or beside `auth.jwt`.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { hono } from "@afora/hono";

class ProgramKey extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ versioned: true, change: ["name"], plugins: (ctx) => [ctx.apiKey] },
) {}
const Keys = repositoryOf({
	entity: ProgramKey,
	actions: ["create", "findById", "findPage", "update"],
});

const access = { scopes: ["keys:manage"] };
const KeyRing = commandOf({
	name: "KeyRing",
	useCases: (ctx) => ({
		create: ctx.apiKeyCreate(Keys, {
			access,
			prefix: "acme_live",
			scopes: ["posts:read", "posts:write"],
			maxLife: { days: 365 },
			route: { method: "post", path: "/keys", status: 201 },
		}),
		revoke: ctx.apiKeyRevoke(Keys, {
			access,
			route: { method: "post", path: "/keys/{id}/revoke" },
		}),
		list: ctx.list(Keys, { access, route: { method: "get", path: "/keys" } }),
	}),
});

export const Program = applicationOf({
	name: "program",
	provider: inMemoryProvider(),
	entities: { ProgramKey },
	repositories: { Keys },
	commands: { KeyRing },
	outputs: {
		Api: outputOf({
			name: "Api",
			commands: [KeyRing],
			pipe: [
				hono({
					auth: {
						jwt: { secret: { env: "JWT_SECRET" } },
						apiKey: { repository: "Keys" },
					},
				}),
			],
		}),
	},
});
```

`POST /keys` with `{ "name": "ci", "scopes": ["posts:read"] }` answers `{ item, key }`. The program sends the key as `Authorization: Bearer <key>`.

- **The key is shown once.** It is in the answer of `apiKeyCreate` and nowhere else: not in a log, a trace, `describe()` or the store, which keeps a digest, masked in every answer. `idempotent` is refused, since it would store the answer. Revoke a key that was lost, and make another one.
- **A key is `<prefix>_<secret>_<id>`.** `prefix` is a word of yours (`key` by default), so that people and secret scanners recognize one. The stored `prefix` is the start of the key, with 6 characters of the secret, to tell keys apart in a list. The id finds the row by its primary key, on any store.
- **Nobody makes a key stronger than they are.** `scopes` lists what may be asked for, and the caller must hold each scope they ask: one they lack is a 403. A scope that only the [row of a team](teams.md#seats-and-scopes-of-the-team) gives, such as one of its plan, is refused in `scopes`, and dropped from a key that has it: a key has it through `auth.team`, while its team does. In a [scoped](repositories.md#tenants) repository they must hold it in the tenant of the call. So `apiKeyCreate` needs an `access` that asks for a caller, and a call in process gives one (`operation.invoke(input, { principal })`).
- **A key cannot make a key,** whatever its scopes: that is a 403. The new one would outlive the key that made it, revoked or expired. `createdBy` is the subject of the person who asked.
- **`maxLife`** is the longest a key may live. The input takes `expiresAt`: a date in the past or after `maxLife` is a 400, and without one the key gets the whole `maxLife`. `maxLife` is 100 years at most, and without it a key with no `expiresAt` has no end.
- **`apiKeyRevoke`** takes `{ id }`, and the key stops on the next request. Revoking twice keeps the first date. `owner` works as in the other use cases.
- **Declare the revocation in a command with `transaction: true`** when something else writes the row of a key often, such as a `lastUsedAt`. Over a provider with [`capabilities.locks`](repositories.md#lock-a-row) (Postgres, synchronous SQLite, memory) a revocation that finds another write came first holds the row and reads it again, and the other writers wait for it. With no transaction, or on a provider with no locks (DynamoDB, asynchronous SQLite), it reads again and tries up to 50 times, with a short random wait. That is enough for a key used by a few programs at once, but it is not a guarantee: under many writes at every moment it may answer the conflict (`RepositoryConcurrencyConflict`), and the key is not revoked. Call it again, and write the row of a key seldom.
- **A deleted key stops too,** also when the entity is deleted [softly](repositories.md) and the repository of `auth.apiKey` does not say so. The standard `restore` is refused over an API key; a repository of yours that restores one makes it work again, so revoke a key that must not come back. When its entity is [renamed](schema-evolution.md), `app.migrate` moves the keys only with `destructive: true`, so that a deleted one does not return.
- **The entity is yours**, and may have other keys, which `apiKeyCreate` takes in its input. It must be [versioned](entities.md#versioned-entities), so that a write that read the key before it was revoked is refused, and the keys of the plugin cannot be in its `change` list, which `entityOf` refuses (`InvalidRecordDeclaration`). `create`, `register` and `teamCreate` refuse it: only `apiKeyCreate` makes one.

<!-- card: api-keys | keywords: api key, api keys, apiKey, apiKeyCreate, apiKeyRevoke, x-api-key, program, script, machine, integration, service account, revoke, scopes, access key | names: ProgramKey=entity, ProgramKeys=repository, CreateProgramKey=useCase, RevokeProgramKey=useCase, Api=output -->
Experimental. `apiKeyCreate` answers `{ item, key }`, the key only once; a caller gives it only scopes they hold. `apiKeyRevoke` ends it. For the keys of a tenant, `auth.apiKey` names a repository without a `scope`, and `tenant`, the scope key; with a team, name the scoped one in its `keys` and the team in the option `team`.

```json afora:partial
{
	"entities": {
		"ProgramKey": {
			"fields": { "name": "text" },
			"plugins": ["apiKey"],
			"versioned": true
		}
	},
	"repositories": {
		"ProgramKeys": {
			"entity": "ProgramKey"
		}
	},
	"useCases": {
		"CreateProgramKey": {
			"generic": "apiKeyCreate",
			"repository": "ProgramKeys",
			"options": {
				"scopes": ["posts:read"],
				"prefix": "acme",
				"maxLife": { "days": 365 }
			},
			"access": { "scopes": ["keys:manage"] },
			"route": { "method": "post", "path": "/keys", "status": 201 }
		},
		"RevokeProgramKey": {
			"generic": "apiKeyRevoke",
			"repository": "ProgramKeys",
			"access": { "scopes": ["keys:manage"] },
			"route": { "method": "post", "path": "/keys/{id}/revoke" }
		}
	},
	"outputs": {
		"Api": {
			"pipe": [
				{
					"sink": "hono",
					"options": {
						"auth": {
							"jwt": { "secret": { "env": "JWT_SECRET" } },
							"apiKey": { "repository": "ProgramKeys" }
						}
					}
				}
			]
		}
	}
}
```
<!-- /card -->

### What a request with a key may do

- **The caller is the key.** Its subject is `apiKey:<Entity>:<id>`, with the name of the entity of the key, never the id alone, so no one is taken for a user, or for a key of another entity, whose id is the same. Its `scopes` are those of the key: it does not follow what the person who made it gains or loses later. Revoke the keys of someone who leaves (`createdBy`), or let [their team](teams.md#the-api-keys-of-a-team) do it.
- **One 401** answers a key that is unknown, revoked or expired. It does not say which.
- **A key and a token are told apart by their form,** never by trying one and then the other. With `header`, as `"header": "x-api-key"`, keys come in a header of their own. A token whose subject starts with `apiKey:` is refused when the sink takes keys.
- **An `authenticator` given in the hooks of the sink replaces `auth.apiKey` too,** as it does `auth.jwt`. To take keys there, use [`apiKeysOf`](#keys-in-other-outputs).
- **It costs one read per request** with a key, by id. When the read fails (the database is down, say) the request is refused with a 500, not a 401, so that a program does not discard a good key.
- **[`auth.check`](#checking-the-token-on-each-request) is for tokens.** A key was just read, so it is not checked again.
- **[`limits`](#limiting-calls) per `subject`** count each key apart.
- **`access: {}` lets a key in**, as any caller. Name a scope where only people should enter, and do not list it in `scopes`.
- **The digest is a SHA-256.** A slow hash protects what a person chose, which can be guessed. The secret of a key is 256 random bits, which cannot, and it is read on every request.
- **A key outlives a new name.** When the entity is renamed with [`previousNames`](schema-evolution.md), or the key of the tenant with `renamedFrom`, the keys made before still work. The subject has the new name, so what was stored by subject (an owner, a limit, an idempotent answer) is that of another caller: move the owners in the same migration. Remove the old name from the declaration, and the keys made under it stop.
- **A WebSocket reads a key when it opens.** One whose `principal` is fixed then keeps its caller until it closes, also after the key is revoked: close the connections of a key you revoke.
- **When a key was last used is not stored,** since that is a write per request. To keep it, give the entity a `lastUsedAt` in its `change` list, and [`patch`](repositories.md) it from the use cases that matter to you, once an hour at most.

### The keys of a tenant

When a scoped repository makes the keys, each one belongs to a tenant. Name the key of the entity that holds it in `tenant`, and a second repository of the entity with no scope, since a key is read before the call has a tenant:

```json
{
	"auth": {
		"jwt": { "secret": { "env": "JWT_SECRET" }, "tenants": "teams" },
		"apiKey": { "repository": "AllKeys", "tenant": "teamId" }
	}
}
```

The scopes of the key then count in its tenant only: the caller is `{ subject, scopes: [], tenants: { [tenant]: scopes }, claims: { teamId } }`, so [`access.tenant`](#access-per-tenant) refuses it in another, and `access.context` can fill the tenant of the call with `"claims.teamId"`. A key made in a scoped repository has its tenant in its digest. So a reader without `tenant` refuses it with a 401, in any program over the same store, and its scopes never count everywhere; and a key whose row is moved to another tenant stops. `tenant` cannot be in the `change` list of the entity: a key made in a repository with no scope counts in the tenant its row names. An application that also holds the scoped repository is told sooner, since its output is refused when it is built. `AllKeys` needs `findById` alone, and nothing should be served over it.

### Keys in other outputs

`apiKeysOf` reads the same keys where the sink has no `auth.apiKey`, as `mcpTools`. `otherwise` gets a request whose credential is not a key:

<!-- docs:code continue -->
```ts
import { jwtOf } from "@afora/core/adapters";
import { apiKeysOf } from "@afora/core/experimental";

const jwt = jwtOf({ secret: { env: "JWT_SECRET" } });
const keys = apiKeysOf({ repository: Program.repositories.Keys });
export const authenticator = keys.authenticator({
	otherwise: jwt.authenticator(),
});
```

`keys.verify(key)` gives the caller of one key, or rejects with `Unauthenticated`.
