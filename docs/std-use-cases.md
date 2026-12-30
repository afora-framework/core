# Standard use cases

`commandOf` gives the `useCases` of a command a context of ready-made use cases, each made for a repository. What a use case takes, returns and does follows the repository and its entity: the actions it declares, how it deletes, the record plugins of the entity and the properties of its keys.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, status: ctx.string })),
	{ change: ["title", "status"], plugins: (ctx) => [ctx.publishable] },
) {}
const Posts = repositoryOf({
	entity: Post,
	deletion: "soft",
	actions: ["findById", "findPage", "create", "update", "delete", "restore"],
});

class MyUseCase extends useCaseOf({
	name: "MyUseCase",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
}) {
	override async execute() {
		return { ok: true };
	}
}

const Blog = commandOf({
	name: "Blog",
	transaction: true,
	useCases: (ctx) => ({
		create: ctx.create(Posts, {
			as: "post",
			omit: ["publishedAt"],
			values: { status: "draft" },
		}),
		list: ctx.list(Posts),
		update: ctx.update(Posts),
		publish: ctx.publish(Posts, { set: { status: "published" } }), // a type error if Post is not publishable
		remove: ctx.delete(Posts),
		restore: ctx.restore(Posts),
		custom: MyUseCase, // classes written by hand go beside them
	}),
});

const { post } = await Blog.run("create", { title: "Hello" });
const { items, total } = await Blog.run("list", { limit: 10 });
await Blog.run("update", { id: post.id, title: "Hello again" }); // status is left as it is
```

Each `ctx.<name>(repository, options?)` gives a use case class, the same as `useCaseOf({ steps })` would: its input and response are typed and validated, `describe()` reports its steps, scope, events, transactions and overrides work as for any use case, and an output exposes it like any other operation. They are [use case plugins](use-cases.md#plugins) in the catalog `StdUseCases`; `StdUseCases.context` is the same `ctx` outside a command, e.g. to depend on one from a use case written by hand (`dependencies: { register: StdUseCases.context.register(Users) }`). The same repository and equal options give the same class, wherever the call is written.

## A resource in one line

`resourceOf(repository, { path })` gives the `useCases` of a command the standard `create`, `get`, `list`, `update` and `delete`, each with the [route](use-cases.md#routes) of a REST resource:

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		change: ["title"],
	},
) {}
const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "findPage", "create", "update", "delete"],
});

const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, { path: "/posts" }),
});
// create: POST /posts (201)        list:   GET /posts
// get:    GET /posts/{id}          update: PATCH /posts/{id}        delete: DELETE /posts/{id}
```

It is only a shortcut for `(ctx) => ({ create: ctx.create(Posts, { route: { method: "post", path: "/posts", status: 201 } }), ... })`. The command is an ordinary one: its operations are typed by the repository, `describe()` shows the same standard use cases with their routes, and `afora.json` round-trips them.

| Option    | Does                                                                                                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`    | the path of the collection; one entity is at `{path}/{id}`                                                                                                                       |
| `actions` | the operations to give, all five by default: `actions: ["get", "list"]` gives a read-only resource, and the type of the command has only those                                   |
| `access`  | who may call them, see [Access](auth.md): one declaration for every operation, or one per operation (`{ create: { scopes: ["posts:write"] } }`; one left out declares no access) |

Each operation needs its repository actions (`create`; `findById` for `get`; `findPage` for `list`; `findById` and `update`; `findById` and `delete`), and a repository that lacks one throws `UseCaseUnavailable` when the command is declared. For anything more an operation needs (`omit`, `owner`, hooks, another name), write that one with `ctx` and spread the rest, since the result is a function of `ctx`:

<!-- docs:code continue -->
<!-- docs:code context
import { useCaseOf } from "@afora/core";

class PublishPost extends useCaseOf({
	name: "PublishPost",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
}) {
	override async execute() {
		return { ok: true };
	}
}
const Edited = commandOf({
	name: "Edited",
/* block */
});
-->
```ts
useCases: (ctx) => ({
	...resourceOf(Posts, { path: "/posts", actions: ["get", "list", "delete"] })(ctx),
	create: ctx.create(Posts, {
		values: { status: "draft" },
		route: { method: "post", path: "/posts", status: 201 },
	}),
	publish: PublishPost, // a use case written by hand
}),
```

When the entity has [formulas](formulas.md), the result also has their use cases, each with its route.

## The use cases

`id` is the `id` field of the entity, and `<as>` the response key (`item` by default).

| Use case               | The repository needs                                           | The entity needs  | Input                                                                                       | Response                          |
| ---------------------- | -------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------- | --------------------------------- |
| `create`               | `create`                                                       |                   | the keys of the entity, see below                                                           | `{ <as>: entity }`                |
| `get`                  | `findById`                                                     |                   | `{ id }`                                                                                    | `{ <as>: entity }`                |
| `list`                 | `findPage`                                                     |                   | `{ limit?, offset? }`, `limit` from 0 to `maxLimit` (100), `offset` from 0                  | `{ items, total, limit, offset }` |
| `search`               | `search`, and an index with `search`                           |                   | `{ q, limit?, offset? }`, as `list`                                                         | `{ items, total, limit, offset }` |
| `report`               | `aggregate`                                                    |                   | the keys of `where` and `filter`, see [Report](#report)                                     | `{ items }`, a group each         |
| `update`               | `findById`, `update`                                           |                   | `{ id }` and each change key that is not sensitive, optional; `null` clears an optional key | `{ <as>: entity }`                |
| `delete`               | `findById`, `delete`                                           |                   | `{ id }`                                                                                    | `{ <as>: entity }`, deleted       |
| `restore`              | `restore` (so `deletion: "soft"`); `exists` too with `owner`   |                   | `{ id }`                                                                                    | `{ <as>: entity }`, alive         |
| `publish`, `unpublish` | `findById`, `update`                                           | `publishable`     | `{ id }`                                                                                    | `{ <as>: entity }`                |
| `archive`, `unarchive` | `findById`, `update`                                           | `archivable`      | `{ id }`                                                                                    | `{ <as>: entity }`                |
| `tag`, `untag`         | `findById`, `update`                                           | `taggable`        | `{ id, tags }`, at least one tag                                                            | `{ <as>: entity }`                |
| `register`             | `findByEmail`, `create`                                        | `authenticatable` | as `create`                                                                                 | `{ <as>: entity }`                |
| `login`                | `findByEmail`                                                  | `authenticatable` | `{ email, password }`                                                                       | `{ <as>: entity }`                |
| `changePassword`       | `findById`, `update`; `increment` too with `token.versionFrom` | `authenticatable` | `{ id, currentPassword, password }`                                                         | `{ <as>: entity }`                |
| `refresh`              | `findById`; `increment` too with `token.rotate`                |                   | `{ refreshToken }`                                                                          | `{ token, refreshToken }`         |
| `logout`               | `increment` with `token.versionFrom`                           |                   | `{}`                                                                                        | `{ token, refreshToken }`, empty  |
| `emailLinkStart`       | `findByEmail`                                                  |                   | `{ email }`                                                                                 | `{ browser }`, sent as a cookie   |
| `emailLinkSend`        | `findByEmail`; `links` too                                     |                   | the input of its job                                                                        | `{ done }`                        |
| `emailLinkFinish`      | `findByEmail`; `create` too with `create`; `links` too         |                   | `{ token }`, and the cookie                                                                 | `{ <as>: entity }` and its tokens |
| `oauthStart` | | | | `{ url }`, and a cookie |
| `oauthCallback` | `findById`; `create` and `delete` too with `create`; `identities` too | | `{ code, state, iss? }`, and the cookie | `{ <as>: entity }` and its tokens |
| `oauthLinkStart` | `findById` | | `{ currentPassword }` when the entity is `Authenticatable`, else nothing | `{ url }`, and a cookie |
| `oauthLink` | `findById`; `identities` too | | `{ code, state, iss? }`, and the cookie | `{ done }` |
| `passwordResetStart`   | `findByEmail`                                                  | `authenticatable` | `{ email }`                                                                                 | `{ done }`                        |
| `passwordResetSend`    | `findByEmail`; `links` too                                     | `authenticatable` | the input of its job                                                                        | `{ done }`                        |
| `passwordResetFinish`  | `findByEmail`, `patch` or `update`; `links` too                | `authenticatable`, versioned | `{ token, password }`                                                                       | `{ done }`                        |
| `emailVerifyStart`     | `findByEmail`                                                  | `authenticatable`, `verifiable` | `{ email }`                                                                   | `{ done }`                        |
| `emailVerifySend`      | `findById`, `findByEmail`; `links` too                         | `authenticatable`, `verifiable` | the input of its job                                                          | `{ done }`                        |
| `emailVerifyFinish`    | `findById`, `findByEmail`, `patch` or `update`; `links` too | `authenticatable`, `verifiable`, versioned | `{ token }`, or `{ email, code, id? }`                                   | `{ done }`                        |
| `changeEmail`          | `findById`                                                     | `authenticatable`, `verifiable` | `{ id, currentPassword, email }`                                              | `{ done }`                        |
| `sessionList`          | `findPage`, `findById`                                         | `session`, with `expires` | `{ limit?, offset? }`                                                      | `{ items, total, limit, offset }` |
| `sessionRevoke`        | `findById`, `delete`                                           | `session`         | `{ id }`                                                                                    | `{ done }`                        |
| `sessionRevokeAll`     | `findMany`, `findById`, `delete`                               | `session`         | `{ keepCurrent? }`                                                                          | `{ revoked }`                     |
| `loginVerify`          | `findById`                                                     | `authenticatable` | `{ challenge, code }`                                                                       | as `login`                        |
| `totpStart`            | `findById`                                                     | `authenticatable` | `{ id, currentPassword, code? }`                                                            | `{ secret, uri }`                 |
| `totpConfirm`          | `findById`                                                     | `authenticatable` | `{ id, code }`                                                                              | `{ recoveryCodes }`               |
| `totpRecovery`         | `findById`                                                     | `authenticatable` | `{ id, currentPassword, code }`                                                             | `{ recoveryCodes }`               |
| `totpStop`             | `findById`                                                     | `authenticatable` | `{ id, currentPassword, code }`                                                             | `{ done }`                        |
| `teamCreate`           | `create`, `findById`                                           |                   | as `create`                                                                                 | `{ <as>: entity }`                |
| `teamInvite`           | `findById`                                                     |                   | `{ email, role }`                                                                           | `{ <as>: invitation }`            |
| `teamInviteSend`       | `findById`                                                     |                   | the input of its job                                                                        | `{ done }`                        |
| `teamInvitations`      | `findById`; `findMany` too with `show`; `findCursor` of the invitations                         |                   | `{ limit?, after? }`                                                                                        | `{ items, next? }`                       |
| `teamJoin`             | `findById`                                                     |                   | `{ token }`, or `{ id }`                                                                    | `{ <as>: member }`                |
| `teamRole`             | `findById`                                                     |                   | `{ memberId, role }`                                                                        | `{ <as>: member }`                |
| `teamRemove`           | `findById`                                                     |                   | `{ memberId }`                                                                              | `{ <as>: member }`, removed       |
| `auditOf`              | `findCursor` of the [audit log](audit.md#reading-it)           |                   | `{ id, limit?, after? }`                                                                    | `{ items, limit, next }`          |
| `auditLog`             | `findCursor` of the [audit log](audit.md#reading-it)           |                   | `{ principal?, entity?, operation?, action?, createdAt?, limit?, after? }`                   | `{ items, limit, next }`          |
| `apiKeyCreate`         | `create`                                                       | `apiKey`          | as `create`, `scopes` and `expiresAt?`                       | `{ <as>: entity, key }`           |
| `apiKeyRevoke`         | `findById`, `update`                                           | `apiKey`          | `{ id }`                                                     | `{ <as>: entity }`                |

A [formula](formulas.md#standard-formulas) gives some of them with their routes, when the entity lists it and `resourceOf` serves it:

| Formula           | Use cases                                                  |
| ----------------- | ---------------------------------------------------------- |
| `publishable`     | `publish`, `unpublish`                                     |
| `archivable`      | `archive`, `unarchive`                                     |
| `taggable`        | `tag`, `untag`                                             |
| `authenticatable` | `register`, `login`, `refresh`, `logout`, `changePassword` |
| `softDeletable`   | `restore`                                                  |
| `ownable`         | The option `owner` in those that change the entity         |

Those of a team are experimental, and need the option `team`: see [Teams](teams.md).

The two of the API keys are experimental, take no hooks, and have options of their own, in [API keys](auth.md#api-keys): `scopes`, `prefix`, `maxLife` and [`team`](teams.md#the-api-keys-of-a-team).

The three of the sessions of a caller are experimental, take no hooks and need `owner: { key: "subject", context }`: see [The sessions of a caller](auth.md#the-sessions-of-a-caller).

The five of a second factor are experimental, take no hooks and need `factors` and `attempts`; `login`, `emailLinkFinish` and `oauthCallback` take `factors` too: see [A second factor](auth.md#a-second-factor).

The three of the link sent by email are experimental, and have options of their own: `job`, `links`, `mail`, `url`, `verified` and others, in [A link sent by email](auth.md#a-link-sent-by-email). `emailLinkStart` takes `attempts`, `before`, `dependencies` and `throws`, and neither of the other two takes hooks. A `create` or a `register` of the same entity cannot take the key of `verified` from its input.

The three of a forgotten password are experimental, and have options of their own: `job`, `links`, `token`, `attempts` and others, in [A forgotten password](auth.md#a-forgotten-password). Only `passwordResetStart` takes `before`, `dependencies` and `throws`.

The four of an identity provider are experimental, take no hooks and have options of their own: `provider`, `identities`, `token`, `create`, `owner` and `attempts`, in [An identity provider](auth.md#an-identity-provider). `oauthCallback` takes `sessions`, `device`, `verified` and `factors` as `login` does.

The four of a verified email are experimental, and have options of their own: `job`, `links`, `code`, `attempts` and others, in [A verified email](auth.md#a-verified-email). Only `emailVerifyStart` takes `before`, `dependencies` and `throws`.

A use case whose repository lacks an action, or whose entity lacks a record plugin, is a type error at the call (`MissingRepositoryAction<"update">`, `MissingRecordPlugin<"publishable">`) and throws `UseCaseUnavailable` when the command is declared, with `details.missing`. So does an option the entity cannot satisfy: an unknown key or option, a required key in `omit`, a `set` on a key that is not a change key.

**What follows the repository.** Only the use cases its actions allow exist. `delete` deletes as the repository does: with `deletion: "soft"` the response carries `deletedAt` and `get` and `list` stop seeing the entity; `restore` exists only for a repository that lists the `restore` action, which needs soft deletion (see [Repositories](repositories.md)), and `restore` of an unknown id throws `RepositoryEntityNotFound`.

**Deleting a parent.** When the repositories of an application declare `parents` (see [Parents](repositories.md#parents)), `delete` of a parent deletes its children with it, at any depth, each hard or soft as its own repository deletes, inside the transaction of its command when it declares `transaction: true` (a failure rolls back the parent and every child; without one, a failure midway leaves the deletes already done). A child declared with `onDelete: "restrict"`, directly or below a cascade, refuses the delete while one is left: nothing is deleted and the call throws `RepositoryDeleteRestricted`, which an output answers with 409. The application adds it to the `errors` of that `delete`, so the OpenAPI document of the operation lists the 409; `describe()` gives the errors as declared, and the parents under `repositories`. A use case written by hand that deletes such a parent gets the same cascade from the repository, and lists `RepositoryDeleteRestricted` in its own `errors` to document it. `restore` brings back only the parent: the children stay deleted.

**What follows the record plugins.** `publish` and `unpublish` call the methods of `publishable`, `archive` and `unarchive` those of `archivable` (`unarchive` calls its `restore`; the use case named `restore` is the one of soft deletion), `tag` and `untag` those of `taggable` with the tags of the input, and each stores the entity. `register`, `login` and `changePassword` are for `authenticatable`: `register` is `create` after checking that the email is free; it does not take the keys a token is made from: a `register` whose input takes a key that the `token.scopesFrom` or `token.claims` of a `login` or `refresh` of the same entity reads throws `UseCaseUnavailable` at declaration, whichever is declared first and in whatever command, so set the key with `values` (or leave an optional one out with `omit`; see [Tokens and sessions](auth.md#tokens-and-sessions)), or give an administrator-only `register` the option `takesTokenKeys: true`, which needs an `access` with `scopes` (the token version key stays refused). `login` gives the entity when `verifyPassword` accepts the password; an unknown email is checked against a password all the same, so that the time of the answer does not tell which emails are registered (see [Changing a password](auth.md#changing-a-password)). `changePassword` changes the password when `verifyPassword` accepts `currentPassword`, and throws `invalid` (`UseCaseInvalidCredentials`, the error of `login`) when it does not. `login` issues no token unless given `token`.

**What follows the properties**, in the input of `create`, `register` and `update`:

- The identity keys (`id`, `createdAt`, `updatedAt`, `deletedAt`) are never taken.
- A key that holds an entity is taken as `<key>Id`, with the `id` field of that entity: the use case loads it through the repository of the `relations` of the target, which must have `findById`, and throws `notFound` when there is none. A key that holds an entity that may be absent, or a list of entities, is left out of the input (give it in `values`, or change it in a use case written by hand); `update` leaves out every key that holds an entity.
- A property that declares a `PropertyInput` takes what it accepts and stores what it converts to: a `Password` key takes a plain password, validated by the password rules at the input (`InvalidUseCaseInput` with issues, a 400), and stores its hash (see [Properties](properties.md)).
- An enum declared with a `default` (`ctx.enumOf(["draft", "published"], { default: "draft" })`) is optional in the input of `create` and `register`, and the entity gets the default when the input leaves it out; `before` and `after` see the input with the default in it. The same holds for an optional enum. An enum inside a nested blueprint or a list is not filled, and a key that the `path` of the use case's `route` takes as a parameter stays required. An enum with no `default` stays required, and the `default` of any other property is only its demo value. To keep the key out of the input, use `values`.
- A key the entity [derives](records.md#derived-keys) is optional in the input of `create` and `register`, and can be listed in `omit`: the entity fills it when it is built, so `before` sees the input without it. A derived value the entity refuses is an invalid input (400) with an issue at the derived key. `omit` does not keep the caller from choosing a key derived from what the input gives; `values` and `computed` do, since a key the use case sets is not derived. A key that the `path` of the `route` takes as a parameter, or that holds an entity, stays required.
- Every other key takes its own field. `update` takes the keys of `options.change`, each optional, and changes only those the input gives.
- `update` tells a key that is left out from one that is `null`: a `PATCH` with `{}` keeps `bio`, and one with `{ "bio": null }` clears it, when `bio` is optional in the entity. The cleared key is stored as absent, `onSet` and the events of the entity see the change, and `before` and `after` see the `null` in the input. `null` for a required key is invalid input, with an issue at that key (a 400), unless its property takes `null` as a value: a required key of type [`json`](properties.md) holds any JSON value, so `null` is stored there. An optional key of type `json` is cleared by it instead. OpenAPI, the contracts and the generated clients type these keys with `null`, in this input only. A use case of your own takes `null` with [`clearableOf`](blueprints.md#a-key-that-null-clears).
- `update` with `clear: "empty"` (experimental) also clears an optional key given an empty text, `""`, as a form sends an emptied field, whatever the rules of the key (a url, a minimum length): the input reads it as `null`, which `before` and `after` see. It is what the [`change` step](use-cases.md#steps) does without `trim`: a blank text such as `"   "` is a value, taken or refused by the key. A step clears a blank text only with `trim: true`, which also trims what is stored; this option has no `trim`. A required key treats an empty text as any other value. An entity with no optional change key of a single value refuses the option with `UseCaseUnavailable`. `clear` is `"null"` by default. In an `afora.json` it is `"options": { "clear": "empty" }`.
- `update` never takes a sensitive key, such as the `password` of `authenticatable`, though it is a change key: whoever could call `update` could set another user's password. The password is changed by `changePassword`, which asks for the current one, and `change.password` stays on the entity for code written by hand. An `update` whose change keys are all sensitive throws `UseCaseUnavailable`, and so does `resourceOf` with its `update`: leave it out of `actions`.
- Sensitive keys are masked in the response by `toJSON`, as in any record: a response never shows a password hash.

<!-- card: register-login-token | keywords: register, login, sign up, signup, session, token, jwt, authenticatable, email, password, 409, 401, credentials, authentication | names: Users=repository, Register=useCase, Login=useCase -->
`register` and `login` need an entity with the `authenticatable` plugin; an email already taken is a 409, wrong credentials a 401. `login` answers a `token` only when given `token.secret`; declare both `public`.

```json afora:partial
{
	"useCases": {
		"Register": {
			"generic": "register",
			"repository": "Users",
			"options": {
				"as": "user"
			},
			"route": {
				"method": "post",
				"path": "/users",
				"status": 201
			},
			"access": {
				"public": true
			}
		},
		"Login": {
			"generic": "login",
			"repository": "Users",
			"options": {
				"as": "user",
				"token": {
					"secret": {
						"env": "JWT_SECRET"
					}
				}
			},
			"route": {
				"method": "post",
				"path": "/sessions"
			},
			"access": {
				"public": true
			}
		}
	}
}
```
<!-- /card -->

## Options

| Option                                                          | Of                                                                            | Does                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                                          | all                                                                           | the `useCaseName`; by default the verb and the entity name, as `CreatePost`, `ListPost`, `RegisterUser`                                                                                                       |
| `route`, `access`                                               | all                                                                           | the [route](use-cases.md#routes) and the [access](auth.md) of the use case, as in `useCaseOf`, checked against the input and the response it ends up with                                                     |
| `token: { secret: { env }, ... }`                               | `login`, `refresh`; `logout`, `changePassword` for `versionFrom`              | the response gains a `token` (and a `refreshToken`, with `refresh`); `versionFrom` and `rotate` end sessions; see [Tokens and sessions](auth.md#tokens-and-sessions)                            |
| `sessions: Repository`                                          | `login`, `refresh`, `logout`, `emailLinkFinish`, `oauthCallback`; `changePassword` and `passwordResetFinish` end them | a session for each device, whose refresh token works once, see [Sessions per device](auth.md#sessions-per-device); experimental in the last four |
| `identities: Repository` | `oauthCallback`, `oauthLink`; `changePassword` and `passwordResetFinish` remove those of the account | experimental: the accounts of identity providers, see [An identity provider](auth.md#an-identity-provider) |
| `device: { label?, address? }`                                  | `login`, `emailLinkFinish`, `oauthCallback`                                                    | experimental: what the session keeps of the request, each `"context.<key>"`, see [The sessions of a caller](auth.md#the-sessions-of-a-caller) |
| `description`, `tags`, `deprecated`                             | all                                                                           | the metadata of the use case                                                                                                                                                                                  |
| `limits: [{ max, per, window }]`                                | all                                                                           | experimental: a 429 past `max` calls in the `window`, see [Limiting calls](auth.md#limiting-calls)                                                                                                            |
| `attempts: { max, window, by }`                                 | `login`, `emailLinkStart`, `passwordResetStart`, `emailVerifyStart`, `changeEmail`, `emailVerifyFinish` with `code`, `oauthLinkStart` (`{ max, window }`) | experimental: a 429 past `max` attempts in the `window`, by email, by a context key or both, see [Limiting attempts](auth.md#limiting-attempts)                                                               |
| `errors: { notFound, conflict, invalid, owner }`                | all                                                                           | exception classes thrown in place of `UseCaseEntityNotFound` (404), `UseCaseEntityConflict` (409, `register`), `RepositoryUniqueViolation` (409, `create` and `teamCreate`; a row of `import` is told in its report, whatever `conflict` says), `UseCaseInvalidCredentials` (401, `login`, `changePassword`); `owner` is `notFound` by default |
| `as`                                                            | all but `list`                                                                | the response key that holds the entity, typed: `{ as: "post" }` gives `{ post }`                                                                                                                              |
| `owner: { key?, context }`                                      | all but `login`, `refresh`; `logout` with `token.versionFrom` and `key: "id"` | the caller owns the entity, see below; `key: "id"` for an entity that is the caller (not for `create`, `register`)                                                                                            |
| `entity: Entity` | `auditOf` | experimental: the entity whose history it gives, see [Audit log](audit.md#reading-it) |
| `omit: [...]`                                                   | `create`, `register`, `update`                                                | optional keys the input does not take                                                                                                                                                                         |
| `computed: [...]`                                               | `create`                                                                      | keys the input does not take and `before` (which it needs) gives back, see [Computed keys](#computed-keys)                                                                                                    |
| `values: { ... }`                                               | `create`, `register`                                                          | values the entity is built with, in place of taking them from the input                                                                                                                                       |
| `relations: { <key>: { shared: true } }`                        | `create`, `register`                                                          | with `owner`, lets the input name an entity of `<key>` that another owner has, see below                                                                                                                      |
| `verify: { job, expiresIn? }`                                   | `register`                                                                    | experimental: asks for the link that proves the email, see [A verified email](auth.md#a-verified-email) |
| `verified: true`                                                | `login`                                                                       | experimental: a 403 (`EmailNotVerified`) until the email is verified, see [A verified email](auth.md#a-verified-email) |
| `takesTokenKeys: true`                                          | `register`                                                                    | the input may take the keys a token is made from; only with an `access` that asks for `scopes`, see [Tokens and sessions](auth.md#tokens-and-sessions)                                                        |
| `set: { ... }`                                                  | `publish`, `unpublish`, `archive`, `unarchive`                                | change keys set before the entity is stored, e.g. `{ status: "published" }`                                                                                                                                   |
| `where: [key, ...]`                                             | `list`                                                                        | keys of the entity matched by equality: each becomes a required key of the input (a path parameter, for a route) and reaches `findPage` as a `where`, see [List by a key](#list-by-a-key)                     |
| `filter: [key, { key, range: true }]`                            | `list`                                                                        | optional keys of the input the caller filters the page by, by equality or by a range, see [Filters](#filters)                                                                                                 |
| `search: [key, ...]`                                            | `list`                                                                        | the keys the optional input `q` searches a text in, regardless of case and accents, see [Search](#search) |
| `orderBy: [{ key, direction? }]`                                | `list`                                                                        | the order of the page; newest first (`createdAt` descending) by default                                                                                                                                       |
| `maxLimit`                                                      | `list`                                                                        | the largest `limit` the input takes, 100 by default; a larger one is `InvalidUseCaseInput` (400, issue `invalid_value`), and the input schema (OpenAPI) says `maximum`                                        |
| `before: ({ input, entity?, dependencies, context }) => input?` | the use cases that write (all but `get`, `list`, `login`)                     | runs before the write and may give back the input to go on with, see [Before and after](#before-and-after)                                                                                                    |
| `after: ({ entity, input, dependencies, context }) => void`     | the use cases that write                                                      | runs after the write, within the transaction of the command                                                                                                                                                   |
| `dependencies: { ... }`                                         | the use cases that write                                                      | repositories, use cases, environments or `Logger` by name, joined to those the use case makes, for `before` and `after`                                                                                       |
| `throws: [...]`                                                 | the use cases that write                                                      | exception classes `before` and `after` throw: added to the errors of the use case                                                                                                                             |

Options are JSON, exception classes and, for the hooks, functions and dependencies, so each use case can be written in `afora.json` too (`before` and `after` as imports).

**`owner`** says that `key` holds who owns the entity, as an id (`ownerId` by default, the key of the `ownable` plugin) or as an entity, and that the key `context` of the context holds the id of the caller. The use case then declares that context (`{ userId: id }`), and:

- `create` does not take the key from the input: it stores the id of the caller, or loads the caller by id for a key that holds an entity (`errors.owner` when there is none);
- `create` loads an entity the input names (`<key>Id`) only if it is the caller's, when it has the same owner key: one of another owner throws `notFound`, as one that does not exist, so a caller cannot attach (and read back in the response) what is not theirs. `relations: { <key>: { shared: true } }` lets any owner's in, for an entity meant to be shared; an entity without that key is not checked. The same holds, in `create`, `register`, `apiKeyCreate` and `update`, for an entity inside an object, a list, a variant or a record, at any depth: `relations` then names the key of the entity that has it inside. `update` accepts what the entity already held. With `owner: { key: "id" }` the entity is the caller itself, and what it holds is compared by its key `ownerId`, the one of `ownable` or one you declare. An entity whose owner is under another name cannot be told from one without an owner, and is not checked: compare it in `before`;
- `get`, `update`, `delete`, `restore`, `changePassword` and the plugin use cases throw `notFound` for an entity of another owner, as if it did not exist;
- `update` with `owner` refuses a change key that holds the owner (`UseCaseUnavailable` at declaration): the caller could give the entity away;
- `list` gives only the entities of the caller.

`key: "id"` says the entity is the caller itself, a user or an account: its own `id` is compared with the context, so `ctx.changePassword(Users, { owner: { key: "id", context: "userId" } })` changes only the caller's password, and `get`, `update` and `delete` work the same way. `create` and `register` refuse it, since the entity is not there yet.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	ExceptionLayers,
	exceptionOf,
	repositoryOf,
} from "@afora/core";

class User extends entityOf(blueprintOf((ctx) => ({ name: ctx.text }))) {}
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, author: User })),
) {}
const Users = repositoryOf({ entity: User, actions: ["findById", "create"] });
const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "create", "delete"],
	relations: [Users],
});
const PostNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "PostNotFound",
	message: "No such post.",
});
const { id: userId } = await Users.create(new User({ name: "Ana" }));

const owner = { key: "author", context: "userId" } as const;
const Blog = commandOf({
	name: "Blog",
	useCases: (ctx) => ({
		create: ctx.create(Posts, { owner }),
		remove: ctx.delete(Posts, { owner, errors: { notFound: PostNotFound } }),
	}),
});
await Blog.run("create", { title: "Mine" }, { context: { userId } });
```

Name the owner key by the domain. `ownable` adds a key named `ownerId`, and `owner` without `key` reads that one; when what the entity calls its owner has a name of its own (the organizer of an event, the author of a post), declare it as a plain field and give it as `key`. The checks are the same as with `ownable`:

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Event extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, organizerId: ctx.id })),
	{ change: ["name"] },
) {}
const Events = repositoryOf({
	entity: Event,
	actions: ["findById", "findPage", "create", "update", "delete"],
});

const organizer = { key: "organizerId", context: "userId" } as const;
commandOf({
	name: "Organizing",
	useCases: (ctx) => ({
		create: ctx.create(Events, { owner: organizer }),
		update: ctx.update(Events, { owner: organizer }),
		list: ctx.list(Events, { owner: organizer }),
	}),
});
```

`create` stores the caller in `organizerId`, and the others find only the events of the caller. In an afora.json it is `"organizerId": "id"` among the fields and `"owner": { "key": "organizerId", "context": "userId" }` in the options. Use `ownable` when a generic `ownerId` is what the API should show.

`restore` with `owner` checks the owner before the entity is back: `findById` does not see a deleted entity, so it reads it with `exists` (`{ where: { id, <key>: caller }, withDeleted: true }`), and the repository must declare the `exists` action (not for `key: "id"`, which compares the input with the context). A deleted entity of another owner throws `notFound` and stays deleted.

<!-- card: owner-check | keywords: owner, ownership, own, mine, caller, userId, context, subject, forbidden, 403, 404, organizer, author, only their, another user, owner check | names: Events=repository, CreateEvent=useCase, GetEvent=useCase -->
`owner` ties an entity to the caller: `create` stores the caller in `key`, and `get`, `update`, `delete` and `list` see only theirs (another's is a 404). `access.context` fills `userId` from the token, never from the request.

```json afora:partial
{
	"useCases": {
		"CreateEvent": {
			"generic": "create",
			"repository": "Events",
			"options": {
				"as": "event",
				"owner": {
					"key": "organizerId",
					"context": "userId"
				}
			},
			"access": {
				"context": {
					"userId": "subject"
				}
			}
		},
		"GetEvent": {
			"generic": "get",
			"repository": "Events",
			"options": {
				"as": "event",
				"owner": {
					"key": "organizerId",
					"context": "userId"
				}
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

<!-- card: create-fixed-values | keywords: values, omit, fixed, default value, status, draft, not from the input, client must not choose, create, mass assignment | names: Post=entity, Posts=repository, CreatePost=useCase -->
`values` sets a key the caller must not choose, and it leaves the input; `omit` leaves out optional keys. With `owner`, always give an `access.context`, or every call is a 400.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": {
				"status": {
					"enum": ["draft", "published"]
				}
			}
		}
	},
	"useCases": {
		"CreatePost": {
			"generic": "create",
			"repository": "Posts",
			"options": {
				"as": "post",
				"values": {
					"status": "draft"
				},
				"owner": {
					"key": "authorId",
					"context": "userId"
				}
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

### List by a key

The most common listing in a content app is the children of a parent. `where` names keys of the entity, each matched by equality:

<!-- docs:code context
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Lesson extends entityOf(
	blueprintOf((ctx) => ({ moduleId: ctx.id, position: ctx.integer })),
) {}
commandOf({
	name: "Course",
	useCases: (ctx) => {
		/* block */
		return {};
	},
});
-->
```ts
const Lessons = repositoryOf({
	entity: Lesson,
	actions: ["findPage", "create"],
	indexes: { byModule: { where: ["moduleId"], orderBy: "position" } },
});

ctx.list(Lessons, { where: ["moduleId"], orderBy: [{ key: "position" }] });
// input: { moduleId, limit?, offset? }, e.g. GET /modules/{moduleId}/lessons
```

Each key is a required key of the input, so it can be a path parameter, and goes to `findPage` as a `where` of equality. A missing value is invalid input: `undefined` and `null` never reach the query. It works with `owner` (the owner key is matched too, and cannot also be named in `where`), `orderBy` and `maxLimit`.

A key the entity lacks, one named twice, one that is optional (the input could leave it out), one that is sensitive or does not hold a scalar value (a `json`, a list, a blueprint, an entity), and `limit` or `offset` throw `UseCaseUnavailable` when the use case is declared. When a declared index of the repository serves the `where` keys (and the owner key) with the first `orderBy` as its order, `describe()` names it as `generic.index` of the use case (`"byModule"` above), and `afora.json` leaves it out, since it follows from the declaration.

### Filters

`filter` names the keys the caller may filter by. Each is an optional input, and one that is left out asks nothing:

<!-- docs:code context
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Order extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.id,
		status: ctx.enumOf(["open", "paid"]),
		total: ctx.integer,
	})),
) {}
const Orders = repositoryOf({ entity: Order, actions: ["findPage"] });
commandOf({
	name: "Shop",
	useCases: (ctx) => {
		/* block */
		return {};
	},
});
-->
```ts
ctx.list(Orders, {
	where: ["shopId"],
	filter: ["status", { key: "total", range: true }],
});
// GET /shops/{shopId}/orders?status=paid&total.gte=100&total.lt=500
```

A key is matched by equality, under its own name. `{ key, range: true }` takes a [range](repositories.md#ranges) instead, as `"<key>.gt"`, `"<key>.gte"`, `"<key>.lt"` and `"<key>.lte"`: flat keys, so they are query parameters as they are. An input the filters do not declare, such as `total.gte` for a key that is not in `filter`, is a 400, as is one of another type. An end takes any value of the type of the key, whatever its `min` and `max`; two lower or two upper ends together, and a time that does not exist (a leap second), are a 400 too.

The keys of `where` and `owner` always hold: a filter only narrows what they give, and cannot name one of them, nor the key of the `scope` of the repository. A key that is sensitive or holds no scalar value, a range of a key without an order, one named twice, and `limit` or `offset` throw `UseCaseUnavailable` when the use case is declared.

A filter by itself makes no index: with `scans: "reject"`, a call whose keys no [index](repositories.md#indexes) serves is refused, so declare one for the filters you expect.

### Search

`search` names the keys a text of the caller is searched in, regardless of [case and accents](repositories.md#text). Each must be in the `text` of the repository:

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class City extends entityOf(
	blueprintOf((ctx) => ({
		country: ctx.string,
		name: ctx.string,
		nick: ctx.optional.string,
	})),
) {}
const Cities = repositoryOf({
	entity: City,
	actions: ["findPage"],
	text: ["name", "nick"],
});
commandOf({
	name: "Atlas",
	useCases: (ctx) => ({
		list: ctx.list(Cities, { where: ["country"], search: ["name", "nick"] }),
	}),
});
// GET /countries/{country}/cities?q=sao
```

The input gets an optional `q` of at most 200 characters, and the page has the entities that hold it anywhere in one of the keys. Spaces around it are left out, and a blank one asks nothing, as when `q` is not given. One with nothing but accents is a 400. `where`, `owner`, `filter` and the scope of the repository hold beside it, so a search only narrows the page.

A key that is sensitive, is not in `text`, or is already matched by `where`, `owner` or the scope throws `UseCaseUnavailable` when the use case is declared, and so does a `where` or a `filter` on a key named `q`. An entity with a key named `or` takes one key to search, which `filter` does not name.

No index serves a search: it reads every entity that `where` and `owner` leave, so declare an [index](repositories.md#indexes) for those. A provider that does not search inside a text, as `@afora/dynamodb`, is refused when the use case is declared or, when it is only made as the application starts, by a call with a `q`, before it reads.

<!-- card: list-by-key | keywords: list, pagination, page, limit, offset, maxLimit, where, filter, children of, path parameter, orderBy, total | names: Posts=repository, ListAuthorPosts=useCase -->
`list` answers `{ items, total, limit, offset }`. A `limit` under 0 or above `maxLimit` (100 by default) is a 400, and so is an `offset` under 0 or above 9007199254740991 (`Number.MAX_SAFE_INTEGER`). Each `where` key is a required input key, so it can be a path parameter.

```json afora:partial
{
	"useCases": {
		"ListAuthorPosts": {
			"generic": "list",
			"repository": "Posts",
			"options": {
				"where": ["authorId"],
				"orderBy": [
					{
						"key": "title"
					}
				],
				"maxLimit": 50
			},
			"route": {
				"method": "get",
				"path": "/authors/{authorId}/posts"
			}
		}
	}
}
```
<!-- /card -->

### Full-text search

`ctx.search(Articles)` (experimental) needs a repository with the action `search` and an index with [`search`](repositories.md#full-text-search), which the formula [`searchable`](formulas.md#searchable) declares. It takes `{ q, limit?, offset? }`, `q` with at most 200 characters, and answers `{ items, total, limit, offset }`, the best answers first. Its options are `owner`, which keeps it to what the caller owns, `maxLimit` (100 by default), and `excerpts: true`, which adds `excerpts`. For another condition, write a use case that calls `search` of the repository.

It is not the option [`search`](#search) of `list`, which finds a part of a word in rows it reads one by one, in the order you ask.

## Report

`ctx.report(Orders, options)` (experimental) gives what [`aggregate`](repositories.md#aggregate) gives of the entities the caller may list: `{ items }`, each a group with what it is grouped by and what `give` asks of it. The repository needs the action `aggregate`.

```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Sale extends entityOf(
	blueprintOf((ctx) => ({
		shop: ctx.id,
		status: ctx.enumOf(["open", "paid"]),
		total: ctx.money({ currency: "BRL" }),
		paidAt: ctx.dateTime,
	})),
) {}
const Sales = repositoryOf({ entity: Sale, actions: ["create", "aggregate"] });

commandOf({
	name: "Sales",
	useCases: (ctx) => ({
		byMonth: ctx.report(Sales, {
			access: { scopes: ["sales:read"] }, // without it or an `owner`, anyone reads any shop's revenue
			where: ["shop"],
			filter: ["status", { key: "paidAt", range: true }],
			by: [{ key: "paidAt", every: "month" }],
			give: { orders: "count", revenue: { sum: "total" } },
			route: { method: "get", path: "/shops/{shop}/sales" },
		}),
	}),
});
// { items: [{ paidAt: "2027-01", orders: 12, revenue: 184000 }] }
```

| Option            | Does                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------- |
| `give`            | what to give of each group, required, as in `aggregate`                                 |
| `by`              | the groups, none by default: without it there is one item, also when nothing matches    |
| `maxGroups`       | the most groups, 1,000 by default and 10,000 at most                                    |
| `owner`           | only the entities of the caller, as for `list`                                          |
| `where`, `filter` | the keys of the input that narrow what is counted, as for [`list`](#list-by-a-key)      |

- `by`, `give` and `maxGroups` are fixed by the declaration: the input takes none of them.
- The name is `Report<Entity>`, and there is no default route. `route`, `access` and the other meta options are those of `list`. It takes no `search`, `orderBy` nor `limit`, and `resourceOf` does not serve it.
- Tenant, soft delete and expiry are those of the repository. The owner is matched last, so no filter replaces it.
- A key that is sensitive or encrypted is refused in `by`, `give`, `where` and `filter` when the use case is declared (`UseCaseUnavailable`), with everything else `aggregate` refuses.
- More groups than `maxGroups`, or two currencies in one sum, throw `InvalidRepositoryQuery`: nothing is cut. A `filter` of the caller can lead to it, and the answer is then an error of the server: bound it, with a required `where` key, a coarser period in `by`, and `{ currency: key }` in `by` for money in more than one currency.
- No group has a minimum size. See [Known limits](limits.md#queries-and-repositories) before you publish one.

In `afora.json` it is `"generic": "report"` with the same `options`.

## Files: export and import

Give a listing as a file a spreadsheet opens, and create entities from the rows of one. Five use cases do it, over CSV and JSON Lines (experimental):

| Use case         | What it does                                              | The repository needs |
| ---------------- | --------------------------------------------------------- | -------------------- |
| `export`         | the listing as CSV or JSON Lines                          | `findCursor`         |
| `import`         | creates an entity for each row of a file                  | `create`             |
| `exportRun`      | the run of the job of `export`, which has no route        | `findCursor`         |
| `importRun`      | the run of the job of `import`, which has no route        | `create`, `findById` |
| `transferStatus` | the state of such a job and the file, for who asked       |                      |

<!-- docs:code context
import { blueprintOf, commandOf, entityOf, repositoryOf, serviceOf, StdUseCases } from "@afora/core";
import type { StorageService } from "@afora/storage";
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, views: ctx.integer, status: ctx.string })),
	{ name: "Post", plugins: (ctx) => [ctx.ownable] },
) {}
const PostRepository = repositoryOf({ entity: Post, actions: ["create", "findById", "findCursor"] });
-->
```ts
const Storage = serviceOf<StorageService>("storage"); // of @afora/storage

const Posts = commandOf({
	name: "Posts",
	useCases: (ctx) => ({
		export: ctx.export(PostRepository, {
			owner: { context: "userId" },
			columns: ["title", "views"],
			filter: ["status"],
			orderBy: [{ key: "createdAt", direction: "desc" }],
			job: "exportPosts",
			storage: Storage,
		}),
		exportRun: ctx.exportRun(PostRepository, {
			storage: Storage,
			orderBy: [{ key: "createdAt", direction: "desc" }],
		}),
		exportStatus: ctx.transferStatus(PostRepository, {
			owner: { context: "userId" },
			storage: Storage,
		}),
		import: ctx.import(PostRepository, {
			owner: { context: "userId" },
			columns: ["title", "views"],
			mode: "all",
		}),
	}),
});
```

The application declares the job, `jobs: { exportPosts: { run: "Posts.exportRun" } }`, with [delivery](jobs.md). The two halves of a job are declared alike: `applicationOf` refuses an `exportRun` whose `format`, `delimiter`, `orderBy` or `storage` differ from those of the `export` that enqueues its job, and an `importRun` whose options differ from those of its `import` (`inlineRows`, `job`, `requester`, `errors` and `throws` aside), naming the option. A job queued before a deploy that changed them ends as `failed`. The context of a job run is read from its input: give `context: { tenantId: "$input.tenantId" }` to the job of a repository with a `scope`, and `context: { userId: "$input.userId" }` to the job of an `import` with `owner`.

### Export

It gives what the listing gives: the same `owner`, `scope`, `where`, `filter`, `search` and `orderBy`, read by cursor, never a row nor a key the listing would not. `columns` are declared; the caller chooses none. A column is a key of the entity, or `<key>Id` for a key that holds an entity, which gives its id. A sensitive or encrypted key, nested ones included, is refused at declaration. So is, in CSV, a key of any JSON (`ctx.json`), since a cell cannot say whether `7` is a number or a text: `format: "jsonl"` takes it.

The answer is JSON: `{ status: "ready", filename, contentType, content, rows }`. To send it as a download, the client saves `content` under `filename`; a use case does not answer a raw `text/csv` body. Past `inlineRows` (1000) rows the answer is `{ status: "queued", id }`, a job stores the file, and `transferStatus` with `{ id }` answers `queued`, `running` with the rows so far, `done`, `failed` or `expired`. When done it gives a `url` of the storage that expires after `expiresIn` seconds of `exportRun` (3600, at most 604800), or `content` when the storage gives no URL, as `localStorage`. Whoever holds the `url` reads the file: it is a sensitive key of the answer, which logs and hooks do not show. Without `job`, more than `inlineRows` rows is refused. The job stops with an error past `maxRows` (100000) or `maxBytes` (50 MB).

### CSV and JSON Lines

`format` is `"csv"` (the default) or `"jsonl"`. CSV is UTF-8 with a byte order mark, lines end in CRLF, and cells are quoted by RFC 4180. `delimiter` is `","` (the default), `";"`, a tab or `"|"`.

A text that starts with `=`, `+`, `-`, `@`, a tab or a line break, or their full width forms, headers included, is written with an apostrophe before it, so a spreadsheet reads it as text. So is such a start after a `,`, `;`, tab, `|` or line break inside a text, quotes before it or not, since a spreadsheet of another locale splits the file by another delimiter: `x;=1` is written `x;'=1`. A number stays a number, so `-5` of a numeric key is `-5`. `import` takes those apostrophes off, so a cell that afora wrote comes back as it was; a text that itself has apostrophes at such a place gets one more, and loses one. In a file written by another program, `'=x` is read as `=x`, and so is `a;'=x` as `a;=x`.

An empty cell is an absent key, and `""` is the empty text. A list or an object is a cell of JSON. In JSON Lines each line is an object by column, and `null` is an absent key.

### Import

The input is `{ content }`, the text of the file. Every row passes the blueprint and the rules of `create`: `owner`, the tenant of the scope, `omit`, `values`, `relations`, `computed`, derived keys, sequences, uniqueness, `before` and `errors`. A column that is not in `columns` is refused; when a column is sensitive, the refusal tells the position of the one it does not know, not its text. `after` is not taken. What `create` refuses at declaration, `import` refuses too.

**Formulas.** What the [formulas](formulas.md) of the entity add to `create` holds for `import`, and what they add to `list` holds for `export`, as for a resource: `owner`, `omit`, `values`, `relations`, `computed`, `before`, `errors` and the `orderBy` or filters of a listing apply without being written again, and an `access` of yours holds over theirs. So over an entity of the formula [`ownable`](formulas.md#ownable), a file does not say who owns its rows: the caller does. A key that a formula leaves out of `create`, sets there or fills with the owner, as the plan of [`planned`](plans-and-seats.md) or `publishedAt` of `publishable`, is no column. The declaration is refused when a formula adds an option these cannot take (`after`, `limits`, `live`, a `maxLimit` of `list`), or when you give one otherwise than it does; `{ use, without: ["create"] }`, or `["list"]`, takes its options away.

The file is refused while it is read, before anything is stored, when it passes `maxBytes` (1 MB), `maxRows` (10000) or `maxCellLength` (10000), holds a value nested more than 1000 levels deep, has a header that is empty, repeated or not a column, or a quote that is not closed. A byte order mark is dropped; CRLF, LF and CR end a line; a quoted cell may hold line breaks; blank lines, the last one included, are skipped. A row with more or fewer cells than the header is an issue of that row.

The answer is `{ status: "done", rows, stored, failed, issues, truncated }`. Each issue has the `row`, counted as a person counts it in the file (the header is row 1), the `column` when there is one, a `code` and a `message`; the message of a sensitive column is "is not valid". At most `maxIssues` (100) come back, and `truncated` says when there were more. A row the database refuses for its data or a constraint, as a NUL character on Postgres, is an issue `RowRefused` of that row, with nothing of the row in its message.

`mode: "all"` (the default) stores nothing when a row fails; `"valid"` stores the good rows. How "all" holds depends on the provider:

- **With transactions** (in memory, SQLite and Postgres with `drizzleProvider`): the rows are stored in one transaction, or in a savepoint of the transaction of the command, and rolled back together.
- **Without them** (DynamoDB, or a provider of yours with no `transaction`): every row is checked first, `before` included, the unique keys of the entity it would be among the rows of the file and against what is stored, and then stored. This is not atomic: a unique value taken in between, or a failing store, leaves the rows stored before it.

Past `inlineRows` (1000) rows, `import` with `job` answers `{ status: "queued", id, rows }` and `importRun` stores them; `transferStatus` gives the progress and, when done, the same report. An import with a sensitive column takes no `job`, so no file holds it. A job needs `findById`. The status says `done` once the rows are there: in a command with `transaction: true`, a commit that fails leaves it `running`, and the retry stores the rows. The file is kept for that, until the transfer expires. With no attempt left, the status stays `running` until then. A job whose file is no longer in the storage ends as `failed`.

A retry of the job, or a second run of it at the same time, stores no row twice: the id of each row is decided before any is stored. This does not hold for ids the database assigns (`Serial`), nor for natural ids the file gives: a retry may store the former again, unless a unique key refuses them, and tells the latter as taken. Two calls with the same file are two imports: to keep a double click from storing twice, declare `idempotent` and send an `Idempotency-Key`.

### Who reads a transfer, and what it holds

A transfer belongs to who asked for it, the `owner` of the use case or `requester: { context: "userId" }`, and to the tenant of a scoped repository. When `transferStatus` has both, both must be those of the call that asked. Anyone else gets the `UseCaseEntityNotFound` of an unknown id. The job reads with the filters, scope and owner of the call that asked, and does not ask for access again: when the access of that caller ends meanwhile, the file is still made, the `access` of `transferStatus` keeps it from being read, and a link already given works until it expires.

The state, the input and the file are objects of the `storage` under `transfers/<id>/`. Keep that storage private. Every transfer expires: one day after it was queued or its run last began, one day after an import is done, and after `expiresIn` once an export is. A job that starts later than that does nothing, and reading the status deletes the input, the file and the filters; set a lifecycle rule on `transfers/` to delete the ones nobody reads.

## The version a change expects

Two people open the same page, and both save. To keep the second from writing over the first, let each change say which version it was made from.

`update`, `delete` and `restore` of a [versioned](entities.md#versioned-entities) entity take an optional `version`. When the stored entity has another one, nothing is written and the call is a `RepositoryConcurrencyConflict`, a `409`. Without `version`, they work as they always did.

Over HTTP the same version can be sent as `If-Match`:

```bash
curl -X PATCH https://api.example.com/pages/01a2 \
  -H 'content-type: application/json' \
  -H 'if-match: "3"' \
  -d '{ "title": "Home" }'
```

The problem has the entity as stored now in `current`, so that a client can show both and ask again:

```json
{
	"type": "urn:afora:exception:RepositoryConcurrencyConflict",
	"title": "RepositoryConcurrencyConflict",
	"status": 409,
	"detail": "...",
	"current": { "id": "01a2", "title": "Start", "version": 4 }
}
```

- **Who sees it.** The version is compared after the entity is found for the caller and after `before`: the `access`, the tenant, the `owner` and a `before` that refuses the call come first, and give their own answer whatever the version. An entity that is not theirs is a `404`, as before. `current` is only the entity of the operation's own update, delete or restore: a conflict raised in a use case it calls, or by a `delete` or `restore` with a `version` written by hand, is a `409` without it. `current` is masked like any response. It is left out of a route that answers `204`, which gives the caller no entity, and out of an operation whose `invoke` a transform of the output replaced, since that transform may hide keys of the response.
- **`If-Match`.** It takes one version between quotes. `*` asks for no version. A weak tag (`W/"3"`) is read as its version, since a proxy that compresses an answer marks its `ETag` so. A list, or a tag that is no version, is a `400` `InvalidIfMatch`, and so is a header that differs from the `version` of the input. Other operations ignore the header.
- **`ETag`.** A successful answer whose only key is a versioned entity has its version as `ETag`, also from a use case written by hand. An entity that holds another entity has none, since its version does not change with the other; read `version` from the body. afora does not answer `If-None-Match`.
- **`412` instead.** A stale change is a `409`, as any other conflict. An output that prefers the status of HTTP says so: `statuses: { RepositoryConcurrencyConflict: 412 }`.
- **Two at the same moment.** Two calls can both pass the comparison. The repository then lets one write and gives the other a `409` without `current`. A hard `delete` removes the row only at that version on the in-memory, Drizzle and DynamoDB providers; another provider may remove a row written in between, unless its `remove` reads `expectedVersion`.
- **With a [key](idempotency.md).** A repeated call gets its stored answer before any version is compared. The version is part of what is compared with the first call.
- **In a browser.** For another origin, the CORS middleware must allow the header `If-Match` and expose `ETag`.

`describe()` marks these use cases `versioned: true`, and so do the contracts an output serves: a contract made from them by `contractOf` or by `afora client` keeps `versioned: true`, which says that the call takes the version also as `If-Match`.

`client.<name>` of a [contract](use-cases.md#contracts) rejects with `ContractCallFailed`, whose `details.problem.current` is the entity, as JSON that was not checked. If the contract lists the exception in `errors`, that class is raised instead, without `current`.

## Before and after

A write often needs a check the entity cannot make alone: a lookup in another repository, data checked against a schema loaded at runtime, a key renamed before it is stored. `before` and `after` put it around the write of a standard use case, without writing the use case by hand:

- `before({ input, entity?, dependencies, context })` runs before the write: first thing in `create`, `register` and `restore`; after the entity is loaded and its owner checked in `update`, `delete` and the plugin use cases, which give it as `entity`. What it gives back, if anything, is the input the use case goes on with (the keys it builds, changes or looks up, `register`'s email check included); `undefined` keeps the input given. The entity still validates what it is built or changed with.
- `after({ entity, input, dependencies, context })` runs after the write, with the entity written and the input `before` gave, before the response is given. In a command with `transaction: true` it runs inside the transaction, so what it throws rolls the write back.
- `dependencies` are repositories, use cases, environments or `Logger`, by name, joined to those the use case makes (`repository`, and `<key>Repository` for each key that holds an entity; a name taken by both is `UseCaseUnavailable`). Both hooks get all of them as the call resolved them, overrides of `execute` included.
- `throws` lists the exceptions the hooks throw: they go to `static errors`, so `describe()` reports them and an output gives them 422 (or what its `statuses` say). An exception with `details.issues`, such as `InvalidJsonData`, is a 400 anyway.

The types follow the repository and the options: `input` is the parsed input of the use case (`omit`, `values` and `owner` taken into account), `entity` an instance of the entity, `dependencies` typed by name and `context` the context `owner` declares (`undefined` without one). `get`, `list` and `login` do not write, so they take no hooks: a type error, and `UseCaseUnavailable` at declaration.

A CMS whose entries hold `data` checked against the JSON Schema of their content type, stored in another repository:

```ts
import {
	blueprintOf,
	checkJsonSchema,
	commandOf,
	entityOf,
	ExceptionLayers,
	exceptionOf,
	InvalidJsonData,
	type JsonValue,
	repositoryOf,
} from "@afora/core";

/** The app's own: how the data of a content type is stored. */
declare function renamed(type: ContentType, data: JsonValue): JsonValue;

const ContentTypeNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "ContentTypeNotFound",
	message: "No such content type.",
});

class ContentType extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.slug, schema: ctx.json })),
	{ unique: ["slug"] },
) {}
class Entry extends entityOf(
	blueprintOf((ctx) => ({ type: ctx.slug, data: ctx.json })),
	{ change: ["data"] },
) {}
const ContentTypes = repositoryOf({
	entity: ContentType,
	actions: ["findBySlug"],
});
const Entries = repositoryOf({
	entity: Entry,
	actions: ["findById", "create", "update"],
});

const Cms = commandOf({
	name: "Cms",
	transaction: true,
	useCases: (ctx) => ({
		create: ctx.create(Entries, {
			dependencies: { contentTypes: ContentTypes },
			throws: [ContentTypeNotFound, InvalidJsonData],
			before: async ({ input, dependencies }) => {
				const type = await dependencies.contentTypes.findBySlug(input.type);
				if (!type) throw new ContentTypeNotFound({ source: input.type });
				checkJsonSchema(type.schema, input.data, { source: input.type }); // InvalidJsonData, a 400 with its issues
				return { ...input, data: renamed(type, input.data) }; // what is stored
			},
			after: async ({ entity, dependencies }) => {
				/* history, notifications: within the transaction */
			},
		}),
		update: ctx.update(Entries, {
			dependencies: { contentTypes: ContentTypes },
			throws: [ContentTypeNotFound, InvalidJsonData],
			before: async ({ input, entity, dependencies }) => {
				if (input.data === undefined) return; // nothing to check
				const type = await dependencies.contentTypes.findBySlug(entity.type);
				if (!type) throw new ContentTypeNotFound({ source: entity.type });
				checkJsonSchema(type.schema, input.data, { source: entity.type });
			},
		}),
	}),
});
```

The hooks are `run` steps of the use case (see [Steps](use-cases.md#steps)): `describe()` gives them as `{ run: "before", fn: { kind: "opaque" }, as: "prepared" }` and `{ run: "after" }`, with the steps after `before` reading `$prepared` in place of `$input`, and the options as `before: { kind: "opaque" }`, the dependencies by registered name and `throws` by exception name.

### Computed keys

A key the caller should not choose but the entity requires, such as the `position` of an item that goes at the end of its parent, is listed in `computed` (`create` only). The input does not take it (nor do the OpenAPI document and the MCP input schema show it), `before` must give it back with the input, and the entity validates it like any other key, so a key it can hold is a required key of the entity and not an optional one in disguise:

<!-- docs:code context
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Lesson extends entityOf(
	blueprintOf((ctx) => ({ moduleId: ctx.id, position: ctx.integer })),
) {}
const Lessons = repositoryOf({
	entity: Lesson,
	actions: ["findPage", "create", "count"],
});
commandOf({
	name: "Course",
	useCases: (ctx) => ({
		/* block */
	}),
});
-->
```ts
createLesson: ctx.create(Lessons, {
	computed: ["position"],
	dependencies: { lessons: Lessons },
	before: async ({ input, dependencies }) => ({
		...input,
		position: await dependencies.lessons.count({ where: { moduleId: input.moduleId } }),
	}),
}),
```

The type of `before` is the input and the computed keys, and it cannot give nothing back. One that forgets a key is an invalid input, which names the key (`position`). `computed` without `before`, a key that is unknown, an identity key, the owner key, one that holds an entity or one also in `omit` or `values` throws `UseCaseUnavailable` at declaration. In an `afora.json`, `options.computed` and `options.before` are written together and survive the round trip.

## In an application

A command registers the standard use cases it holds, under their names, so they are not listed in `useCases` (see [Applications](applications.md)); their repositories, the repositories of the entities they load and the errors given in options are checked like the dependencies and errors of any use case. Two use cases with the same name, e.g. `ctx.list(Posts)` and `ctx.list(Posts, { owner })`, conflict until one is given a `name`. `describe()` gives each `generic: { name, version, repository, options }`.

## Health and readiness

Two standard use cases are made for no repository: they are what a platform calls ([Run in a container](recipes/container.md)).

```ts
import { commandOf, healthCheckOf, outputOf, readinessCheckOf } from "@afora/core";

const Probes = commandOf({
	name: "Probes",
	useCases: {
		health: healthCheckOf(),
		ready: readinessCheckOf({ timeoutMs: 1000 }),
	},
});
const ProbeApi = outputOf({ name: "ProbeApi", commands: [Probes] });
```

`healthCheckOf` answers `GET /health` with 200 `{ "status": "ok" }` and asks nothing, so a database that is away does not make the platform restart the process.

`readinessCheckOf` answers `GET /ready` with 200 `{ "status": "ready", "failed": [] }`, or 503 `{ "status": "unavailable", "failed": [...] }`. The application that registers it asks each of its providers: the default one (`default`, or its key in `providersOf`), those of `providersOf` (their keys) and one only a repository declares (the name of the repository). Each gets `timeoutMs`, 2000 by default, to answer its `ping`, so a database that hangs does not hang the check, and one still waiting is not asked again. A result is kept for one second. Queues, publishers and services are not checked. The answer has names only, never an error, an address or a credential; the log gets `readiness.failed` with the same names. Before `app.start()` and after `app.stop()` it answers 503 and names `application`.

`drizzleProvider` and `dynamoDbProvider` have a `ping`. A provider without one is not asked, so write it in yours ([`IRepositoryProvider`](reference/api.md)) for readiness to cover it.

Both are public (`access: { "public": true }`) unless `access` says otherwise, so an output with `access: { "required": true }` serves them. They take `name`, `route`, `access`, `description`, `tags` and `deprecated`, and no `limits`. Keep them in a command of their own, outside the context and the middleware of the rest.

## Limits

- No pluralization: `ctx.list(Posts)` is `ListPost`; name it (`{ name: "ListPosts" }`).
- `list` filters by `owner` and by the keys of `where`, all by equality, and by the optional keys of [`filter`](#filters) and the text of [`search`](#search), and pages by `offset`, at most `maxLimit` entities a page.
- `restore` does not follow `parents`: the children a soft delete reached stay deleted.
- A key that holds an entity that may be absent, or a list of entities, is not taken by an input.
- One behavior per property class: the input of a `Password` is always a plain password.
