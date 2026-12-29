# Formulas

A behavior is often several declarations: "posts can be published" is a record plugin on the entity, two use cases in a command, their routes, sometimes an index and a job. A formula holds them under one name, and an entity that lists it gets each one where it belongs.

Formulas are experimental: what they are may change in any release. `entityOf` takes the standard ones by name; what declares and reads them comes from `@afora/core/experimental`.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text })),
	{ name: "Post", change: ["title"], formulas: (ctx) => [ctx.publishable] },
) {}

const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "findPage", "create", "update", "delete"],
});

const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, {
		path: "/posts",
		access: {
			publish: { scopes: ["posts:publish"] },
			unpublish: { scopes: ["posts:publish"] },
		},
	}),
});

new Post({ title: "Hi", body: "..." }).publish().isPublished; // true
Blog.operations; // create, get, list, update, delete, publish, unpublish
Blog.useCases.publish.route; // { method: "post", path: "/posts/{id}/publish" }
```

## Standard formulas

| Formula           | Record plugin                                      | Use cases, under the path of the resource                                                                                                       |
| ----------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `publishable`     | `Publishable`                                      | `publish` (`POST /{id}/publish`) and `unpublish` (`POST /{id}/unpublish`)                                                                       |
| `archivable`      | `Archivable`                                       | `archive` (`POST /{id}/archive`) and `unarchive` (`POST /{id}/unarchive`)                                                                       |
| `taggable`        | `Taggable`                                         | `tag` (`POST /{id}/tag`) and `untag` (`POST /{id}/untag`)                                                                                       |
| `ownable`         | `Ownable`                                          | None of its own: the owner in every standard use case that changes the entity                                                                   |
| `authenticatable` | `Authenticatable`                                  | `register` (`POST`), `login` (`POST /login`), `refresh` (`POST /refresh`), `logout` (`POST /logout`), `changePassword` (`POST /{id}/password`) |
| `softDeletable`   | None: it requires `deletion: "soft"` of the repository | `restore` (`POST /{id}/restore`)                                                                                                            |
| `searchable`      | None: it gives the repository an index                 | `search` (`GET /search?q=`)                                                                                                                 |

What each plugin adds to the entity is in [Standard properties](std-properties.md). The formulas combine in any order. The plugins and the use cases stay as they are: an entity that lists `plugins: (ctx) => [ctx.publishable]`, with `ctx.publish(Posts)` in a command, keeps working. `describe()` gives the same for both, but for the name of the formula.

**Rows stored before the formula.** `ownable` adds the required key `ownerId`, and `authenticatable` adds `email` and `password`. A row stored without them is no longer valid, and one such row fails a whole `list` with `InvalidRepositoryData`. Give every row a value before you deploy the formula, or declare one with an `upgrade` step, which each read applies and `app.migrate` writes:

```ts
import { blueprintOf, entityOf } from "@afora/core";

const SYSTEM = "0190a000-0000-7000-8000-000000000000";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Post",
		formulas: (ctx) => [ctx.ownable],
		schemaVersion: 2,
		upgrade: { 2: (data) => ({ ownerId: SYSTEM, ...data }) },
	},
) {}
```

In a database with columns, add the column with a migration of your own, and fill it, before the version that requires it runs: `app.migrate` does not add the column of a record plugin, and refuses a table that lacks it. The other standard formulas add only optional keys, which an old row may lack, and need their column too. See [Schema evolution](schema-evolution.md).

### `publishable`, `archivable` and `taggable`

Each gives its record plugin and the use cases that change it. The resource says who may call them.

**Keys the input does not take.** `create`, `register` and `apiKeyCreate` leave `publishedAt` and `archivedAt` out of their input: only `publish` and `archive` set them, for whoever their access lets in. The options `omit` of several formulas add up. To let `create` take the date, as an import does, leave that part out of the entity with `{ use: ctx.publishable, without: ["create"] }`, or `{ "use": "publishable", "without": ["create"] }` in `afora.json`. A `create` written by hand must leave the same keys out, with `omit` or by setting them in `values`.

`tags` stays in the input of `create`: who makes an entity may label it, and that changes nothing already there. When tags decide something, such as who sees the entity, write `create` by hand with `omit: ["tags"]`. `register`, which anyone may call, leaves them out.

`update` takes only the keys listed in `change` of the entity. A formula puts none of its keys there; if you list `publishedAt`, `archivedAt` or `tags` yourself, whoever may call `update` can set it.

<!-- card: publishable | keywords: formula, unpublish, publishable formula, formulas, resource, resources, publishedAt | names: Post=entity, Posts=repository, Blog=command -->
The formula `publishable` gives `publishedAt`, `publish` and `unpublish`, with their routes; the resource says who may call them.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text" },
			"formulas": [
				"publishable"
			]
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [],
					"access": {
						"publish": {
							"scopes": [
								"posts:edit"
							]
						},
						"unpublish": {
							"scopes": [
								"posts:edit"
							]
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

<!-- card: archivable | keywords: formula, unarchive, archivable formula, archive formula, formulas, archivedAt | names: Post=entity, Posts=repository, Blog=command -->
The formula `archivable` gives `archivedAt`, `archive` and `unarchive`, with their routes. An archived entity is still in every listing.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text" },
			"formulas": [
				"archivable"
			]
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [],
					"access": {
						"archive": {
							"scopes": [
								"posts:edit"
							]
						},
						"unarchive": {
							"scopes": [
								"posts:edit"
							]
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

<!-- card: taggable | keywords: formula, untag, taggable formula, tag formula, formulas, tags | names: Post=entity, Posts=repository, Blog=command -->
The formula `taggable` gives the list `tags`, `tag` and `untag`, with their routes. `where` of `list` cannot ask for one tag of the list.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text" },
			"formulas": [
				"taggable"
			]
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [],
					"access": {
						"tag": {
							"scopes": [
								"posts:edit"
							]
						},
						"untag": {
							"scopes": [
								"posts:edit"
							]
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

### `ownable`

`create`, `import` and `importRun` fill `ownerId` from the caller. `update`, `delete`, `restore`, and the use cases of `publishable`, `archivable`, `taggable`, `authenticatable` and the plugin `apiKey`, make or change an entity only for its owner: for anyone else it does not exist, a 404. The caller is `userId` of the context, which the access of these use cases takes from the `subject` of the token, so they need no entry in the resource. An entry of yours replaces that access: give it a `userId` too.

What the formula keeps for its owner cannot be public in a resource: nothing in a public call says who the owner is, so the resource is refused. That includes `register`. When your server puts `userId` in the context itself, with `context.variables` or `context.headers` of the output, leave the operation out of the resource and write it by hand with `access: { public: true }` and the same `owner`. A header is what the client says, unless a proxy of yours sets it. An entity that is itself the account is its own owner: do not give it `ownable`. When accounts belong to who makes them, give `register` an access that asks for a caller.

A standard use case written by hand over the entity needs the same `owner`, as `ctx.apiKeyRevoke(Keys, { access, owner: { context: "userId" } })` for an entity with the plugin `apiKey`. Without it the command is refused. `owner: { key: "ownerId", context: "userId" }` is the same owner.

**Other formulas.** The owner is only held by what carries it, so an entity with `ownable` refuses, when it is declared, a use case, a job, a subscription or a view of another formula that does not: a standard one above, under its own name, is taken, and so is what a formula with [`carriesOwner`](#declaring-a-formula) gives, such as `authenticatable`, `searchable` and [`retrievable`](rag.md#retrieval-over-entities). Where the formula allows it, `{ use, without }` leaves out what is refused. So `ownable` does not go with `sellable`, `stocked`, `cart` and `orderable` of [`@afora/store`](store.md), `billable` and `metered` of [`@afora/payments`](payments.md), the formulas of [`@afora/content`](content.md), nor one of yours that does not say `carriesOwner`.

`create` also looks at what the input names. A comment on a post of someone else gets a 404 when the post is `ownable` too. To let it point to any post, write `create` by hand, with the same `owner` and a [shared relation](std-use-cases.md):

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
	{ name: "Post", formulas: (ctx) => [ctx.ownable] },
) {}
class Comment extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text, post: Post })),
	{
		name: "Comment",
		formulas: (ctx) => [ctx.ownable],
	},
) {}

const Posts = repositoryOf({ entity: Post, actions: ["findById"] });
const Comments = repositoryOf({
	entity: Comment,
	actions: ["findById", "create", "delete"],
	relations: [Posts],
});

const Talk = commandOf({
	name: "Talk",
	useCases: (ctx) => ({
		...resourceOf(Comments, { path: "/comments", actions: ["delete"] })(ctx),
		create: ctx.create(Comments, {
			owner: { context: "userId" },
			relations: { post: { shared: true } },
			route: { method: "post", path: "/comments", status: 201 },
			access: { context: { userId: "subject" } },
		}),
	}),
});

Talk.operations; // delete, create
```

It guards changes, not reads. `get` and `list` give any entity to whoever may call them. To keep them to the owner, leave them out of `actions` and write them with the option `owner`.

<!-- card: ownable | keywords: formula, ownerId, ownable formula, owner formula, formulas | names: Post=entity, Posts=repository, Blog=command -->
The formula `ownable` fills `ownerId` from the caller, and only the owner changes the entity: anyone else gets a 404. `get` and `list` stay open to who may call them.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text" },
			"formulas": [
				"ownable"
			]
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [
						"create",
						"update",
						"delete"
					]
				}
			}
		}
	}
}
```
<!-- /card -->

### `authenticatable`

It takes options:

| Option   | What it is                                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token`  | The tokens of `login` and `refresh`. `secret: { env }` and `refresh: { expiresIn }`, in seconds, are required. `expiresIn`, `issuer`, `audience`, `algorithm`, `scopes`, `scopesFrom` and `claims` are those of [`login`](std-use-cases.md) |
| `values` | What a new account starts with, as `{ roles: ["member"] }`. The caller of `register` cannot set these keys. It takes no `email` and no `password`                                                                                                                       |

The secret is always the name of an environment variable, since `describe()` shows the options of a formula. `changePassword` is for the account of the caller. The other four need an access from the resource.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, roles: ctx.list.string })),
	{
		name: "User",
		formulas: (ctx) => [
			ctx.authenticatable({
				token: {
					secret: { env: "JWT_SECRET" },
					refresh: { expiresIn: 2_592_000 },
					scopesFrom: "roles",
				},
				values: { roles: ["member"] },
			}),
		],
	},
) {}

const Users = repositoryOf({
	entity: User,
	actions: ["findById", "findByEmail", "create", "update"],
});

const open = { public: true } as const;
const Accounts = commandOf({
	name: "Accounts",
	useCases: resourceOf(Users, {
		path: "/users",
		actions: [],
		access: { register: open, login: open, refresh: open, logout: open },
	}),
});

Accounts.operations; // register, login, refresh, logout, changePassword
```

A `register` anyone may call takes every other key from the caller, `roles` included: without `scopesFrom`, which refuses it, set such a key in `values`. The formula guards only `changePassword`: an `update` in `actions` changes any account, for whoever its access lets in.

On an entity with the plugin `verifiable`, `register` leaves `emailVerifiedAt` out, and `values` cannot set it: a new account has yet to prove its email.

`register` has the route of `create`, so the resource leaves `create` out. TypeScript does not check the input of `register`, whose keys depend on `values`: it is checked when it runs. Sessions that can be revoked and tokens with a version need more of the entity: leave those use cases out with `without`, and [write them by hand](auth.md).

<!-- card: account-formula | keywords: authenticatable formula, account formula, formulas | names: Account=entity, Accounts=repository, SignIn=command -->
The formula `authenticatable` gives `register`, `login`, `refresh`, `logout` and `changePassword`; leave `create` out of the resource. The secret is the name of a variable.

```json afora:partial
{
	"entities": {
		"Account": {
			"fields": {
				"name": "text"
			},
			"formulas": [
				{
					"use": "authenticatable",
					"token": {
						"secret": {
							"env": "JWT_SECRET"
						},
						"refresh": {
							"expiresIn": 2592000
						}
					}
				}
			]
		}
	},
	"repositories": {
		"Accounts": {
			"entity": "Account"
		}
	},
	"commands": {
		"SignIn": {
			"resources": {
				"Accounts": {
					"path": "/accounts",
					"actions": [],
					"access": {
						"register": {
							"public": true
						},
						"login": {
							"public": true
						},
						"refresh": {
							"public": true
						},
						"logout": {
							"public": true
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

### `softDeletable`

`delete` keeps the row, every listing leaves it out, and `restore` brings it back. That is what `deletion: "soft"` of the [repository](repositories.md) does: the formula requires it, and gives `restore` its route.

<!-- card: soft-deletable | keywords: formula, softDeletable formula, soft delete formula, formulas | names: Post=entity, Posts=repository, Blog=command -->
The formula `softDeletable` gives `restore` with its route, and needs `"deletion": "soft"` on the repository.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text" },
			"formulas": [
				"softDeletable"
			]
		}
	},
	"repositories": {
		"Posts": {
			"entity": "Post",
			"deletion": "soft"
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [
						"delete"
					],
					"access": {
						"delete": {
							"scopes": [
								"posts:edit"
							]
						},
						"restore": {
							"scopes": [
								"posts:edit"
							]
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

### `searchable`

[Full-text search](repositories.md#full-text-search) over keys of the entity. It gives every repository of the entity the index `words`, and `search` its route, `GET /search?q=` under the path of the resource:

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.optional.string })),
	{
		name: "Post",
		formulas: (ctx) => [
			ctx.searchable({ keys: ["title", "body"], language: "english" }),
		],
	},
) {}
const Posts = repositoryOf({
	entity: Post,
	actions: ["create", "findById", "search"],
});
const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, {
		path: "/posts",
		actions: ["create", "get"],
		access: { public: true },
	}),
});
Blog.useCases.search.route; // { method: "get", path: "/posts/search" }
```

| Option     | What it is                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| `keys`     | 1 to 8 keys of the entity that hold a text, none of them sensitive                                          |
| `language` | The language of the texts, for Postgres: a word is found by its stem. Without it, words are compared whole   |
| `excerpts` | `true` adds `excerpts` to the answer: the part of each text around the words, as text with positions        |
| `owner`    | `{ key?, context }`: finds only what the caller owns. It needs an access that identifies the caller          |

Without `owner`, a search gives what a `list` without `owner` gives: every entity the repository reads, whoever owns it. When a list is kept to its owner, keep the search to them too.

A stored row is searched once [`app.migrate`](schema-evolution.md#appmigrate) has filled the index. Until then a search is refused, so run it before the version with the formula takes requests.

<!-- card: searchable | keywords: formula, full-text search, searchable formula, search, q, excerpts, words, formulas | names: Post=entity, Posts=repository, Blog=command -->
The formula `searchable` gives `search`, `GET /posts/search?q=`, over the words of its `keys`.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": { "title": "text", "body": "string?" },
			"formulas": [
				{ "use": "searchable", "keys": ["title", "body"], "language": "english" }
			]
		}
	},
	"repositories": {
		"Posts": {
			"entity": "Post"
		}
	},
	"commands": {
		"Blog": {
			"resources": {
				"Posts": {
					"path": "/posts",
					"actions": [
						"get"
					],
					"access": {
						"get": {
							"public": true
						},
						"search": {
							"public": true
						}
					}
				}
			}
		}
	}
}
```
<!-- /card -->

## Where each part goes

| Part                    | Where it goes                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `plugins`               | The entity: its keys, its members and the options of each plugin.                              |
| `events`                | The entity: `onCreate`, `onUpdate`, `onDelete`, `onRestore` and `emits`, after its own.                     |
| `indexes`               | Every `repositoryOf` of the entity.                                                            |
| `useCases`              | `resourceOf` over a repository of the entity, under its `path`.                                |
| `operations`            | The standard operations of that `resourceOf`: options added to them.                           |
| `jobs`, `subscriptions` | The application that lists the entity, as `<entity><Name>`: `postPurge` for `purge` on `Post`. |
| `views`                 | The `blueprints` of that application, as `<Entity><Name>`: `PostSummary`.                      |

`resourceOf` is the one door for use cases. A command that only reads `Posts` gets none of them, so no route appears that you did not ask for. With `actions: []`, `resourceOf` gives only those of the formulas. The repository declares the actions they need, as for any standard use case: one it lacks throws `UseCaseUnavailable`.

**Access.** An entry of `access` for an operation, as `publish` above, wins over the access of any formula. When `access` is one declaration for every operation and the formula has another, the command is refused and asks for an entry by operation: neither one is chosen for you. The same goes for two formulas that give one operation a different access. An entry that names no operation is refused too, and one that is `undefined` says nothing.

A formula adds operations you did not write, so none of them is open by silence. When neither the resource nor the formula says who may call one, as with `publish` and `unpublish`, the command is refused and asks for an entry. Write `{ public: true }` if anyone may.

**Two resources in a command.** When both give an operation of one name, call one of them something else with `names`:

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
class Page extends entityOf(Fields, {
	name: "Page",
	formulas: (ctx) => [ctx.publishable],
}) {}
class Note extends entityOf(Fields, {
	name: "Note",
	formulas: (ctx) => [ctx.publishable],
}) {}
const Pages = repositoryOf({ entity: Page, actions: ["findById", "update"] });
const Notes = repositoryOf({ entity: Note, actions: ["findById", "update"] });

const access = { scopes: ["editor"] };
const Site = commandOf({
	name: "Site",
	useCases: (ctx) => ({
		...resourceOf(Pages, { path: "/pages", actions: [], access })(ctx),
		...resourceOf(Notes, {
			path: "/notes",
			actions: [],
			access,
			names: { publish: "publishNote", unpublish: "unpublishNote" },
		})(ctx),
	}),
});

Site.operations; // publish, unpublish, publishNote, unpublishNote
```

`access` still names each operation as the resource does. Passing the use case on under another key by hand, `publishNote: publish`, is the same.

**Jobs and subscriptions** run a use case of the formula, so one command of the application has to serve it, and only one. An application that no command serves yet can be declared, for another one that `extends` it to serve; `start()`, `deliveries.drain()` and `deliveries.start()` refuse it. Two applications that each serve the same job of one they both extend cannot be extended together, as with any job declared twice.

## Leaving a part out

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Page extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		formulas: (ctx) => [{ use: ctx.publishable, without: ["unpublish"] }],
	},
) {}
```

`without` takes the names of use cases, operations, indexes, jobs, subscriptions and views, and `"events"` for the events. It cannot leave out a record plugin, a part the formula says it `keeps`, or a use case that a job or a subscription left in runs. A name that is no part of the formula is refused.

## Replacing a part

An entry can put a use case of yours in the place of one of the formula, or run something around it, and keep the rest.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	UseCaseEntityNotFound,
	useCaseOf,
} from "@afora/core";
import type { FormulaHookCall } from "@afora/core/experimental";

const record = ({ input }: FormulaHookCall) => console.log(input);

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Post",
		formulas: (ctx) => [
			{
				use: ctx.publishable,
				replace: { publish: "MyPublish" },
				before: { unpublish: record },
			},
		],
	},
) {}
const Posts = repositoryOf({ entity: Post, actions: ["findById", "update"] });

class MyPublish extends useCaseOf({
	name: "MyPublish",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf(() => ({ item: Post })),
	route: { method: "post", path: "/posts/{id}/publish" },
	access: { scopes: ["editor"] },
	errors: [UseCaseEntityNotFound],
	dependencies: { posts: Posts },
}) {
	override async execute({ posts = this.dependencies.posts } = {}) {
		const post = await posts.findById(this.input.id);
		if (!post) throw new UseCaseEntityNotFound({ source: "MyPublish" });
		return { item: await posts.update(post.publish()) };
	}
}

const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, {
		path: "/posts",
		actions: [],
		access: { scopes: ["editor"] },
		useCases: { MyPublish },
	}),
});

const App = applicationOf({
	name: "blog",
	provider: inMemoryProvider(),
	entities: { Post },
	repositories: { Posts },
	commands: { Blog },
});

App.describe().useCases.MyPublish?.replaces; // { part: "publish" }
```

A use case that needs the repository is written after the entity, so the entity names it and `resourceOf` has it by that name in `useCases`. `replace` also takes the class itself, or a function of the use case of the formula that gives a class: `(Part) => class extends Part { ... }`.

**What replaces a part declares the same as the part:** route, access, input, response, context, errors, idempotency and limits. They are compared when the command is declared, and one that differs is refused with `InvalidFormula` unless the entry says so:

- `{ use: MyPublish, access: { public: true } }` says who may call it, and has to be exactly what the class declares.
- `{ use: MyPublish, differs: ["input", "errors"] }` names the rest: `route`, `input`, `response`, `context`, `errors`, `idempotent`, `limits`.
- When another formula adds options to the part, as `ownable` adds the `owner`, a class of your own does not have them. It says `differs: ["owner"]`, or `["options"]` for any other.
- When the repository has a [`scope`](repositories.md#tenants), a class that depends on a repository of the same entity without it, itself or by a use case it calls, reaches every tenant. It says `differs: ["scope"]`.

`describe()` marks the use case with `replaces: { part, differs?, wider? }`. `wider` lists what lets more through than the part would, or may: another access, an owner, a scope or a limit that is not the one of the part, a key of the context it does not take, and another input or answer, with each sensitive key the answer shows. What cannot be compared counts as wider. A class that several commands serve has in `wider` what is so in any of them, and `commands.<name>.resources.<repository>.replaces` tells each command apart. What the class does inside is not compared.

**`before` and `after`** run around the use case of the formula, which keeps its checks. Each is a function or a use case class (or the name of one in `useCases`):

- `before` runs once access and input were checked, and after the first `find` and `ensure` steps, such as the check of the owner. If it throws, the use case stops and nothing is written.
- `after` runs before the answer is given, in the transaction of the command. If it throws, a command with `transaction: true` undoes what was written; without a transaction, the write stays.
- A function gets `{ input, context }`, and `result` in `after`, as deep frozen copies. What it returns is ignored, so neither one can change the caller, the input or the answer.
- A use case takes the keys its input declares: in `after`, those of the answer and of the one record in it, then those of the input. Register it in the application, as any use case another one runs.
- Sensitive values come masked, and a use case that asks for one is refused, until the entry says why: `{ use: Audit, sensitive: { email: "the audit log names the account" } }`. `describe()` shows the reason. The tokens, keys and codes a standard use case answers are sensitive here, though its caller gets them.
- A record that `sensitive` names is given to a function as plain data, its values in clear, and not as the instance.

**What cannot be replaced.** A formula names in `keeps` the parts its guarantees rest on, and replacing one is refused with the reason. In `authenticatable` those are `register`, `login`, `refresh` and `changePassword`: leave one out with `without` to write your own. They still take a hook, but for a `refresh` with `sessions`, which keeps what it wrote when it refuses.

`without`, `replace` and a hook exclude each other on one part. [`afora eject`](cli.md#afora-eject) refuses a part with code around it, `afora remove` names the files it leaves, and `afora check` and `afora upgrade-formula` list the parts to compare again when the formula has a new version. In `afora.json`, see [Replacing a part in a spec](afora-json.md#replacing-a-part-in-a-spec).

## Writing a formula out

When an entity needs something a formula does not offer, [`afora eject publishable --from Post`](cli.md#afora-eject) replaces the formula in `afora.json` by the record plugin, the use cases and the indexes it gave, with their routes, options and access. The application of that spec is the same, and from then on those declarations are yours to change: a newer version of the formula no longer reaches them. The keys of the JSON may come in another order, with what was written out after what was there, and so may the plugins in `describe()`. `--only publish` writes out one use case and keeps the rest of the formula, with `without`. A standard operation the formula added options to, as `update` with `ownable`, is written out with them.

A spec that `extends` this one is another application. What the formula gave the resources that spec has itself, a use case or the `owner` of an `update`, is not written there, and it no longer gets it. The command names what those specs lose before it asks, compares each `afora.json` of the repository or workspace that extends this one, and writes nothing when one would not stay the same: write what it would lose there by hand first, with the same options. For a spec that is elsewhere, run `afora diff` on it, as it was and as it is.

## Versions

A formula has a version, and a new one of it may change an application whose spec did not change. `afora.lock.json`, beside the spec, records what each applied formula gave when you accepted it. `afora add` writes the entry, and [`afora check`](cli.md#afora-check) refuses a version that is not the accepted one, with the list of what changed. [`afora upgrade-formula publishable`](cli.md#afora-upgrade-formula) shows what that means here, with access that widens first, and records it once you confirm. A formula the lock does not have is not refused: `check` asks you to record it with the same command. The tools of `@afora/mcp` hold a spec to the same lock: while a formula is not the accepted one, they write no spec that applies it and generate no code. Commit the file.

A formula of a package is also compared by what it gives, so one that changed and kept its version is refused too: its keys, those of the record plugins it names or requires included, the default an enum gives a key that is left out, its parts and their access, the sensitive keys it uses, the versions of its plugins and the module it comes from. The comparison is strict: what `afora` does not know how to compare counts as a change. Code is not compared, so a version that changes only the body of an `upgrade` or of a use case is told by its number alone.

The data of a package made before afora told the default of an enum declared as a class (`class Role extends enumOf(...) {}`) says nothing of it, and neither does a lock recorded from it. That alone is never refused: `check` warns with `formula_not_recorded` and names the default of now, and `upgrade-formula` records it. From then on another default is a change like any other.

**The version of a standard formula is its own**, not that of `@afora/core`: it rises when what the formula gives does, a major for what breaks an application or its rows, a minor for what only adds. A release of `@afora/core` that changes no formula asks for nothing.

**Stored rows stay readable.** A version says in the formula itself what became of its keys: `renamedFrom` and `fill` on a key ([fill and renamedFrom](schema-evolution.md#fill-and-renamedfrom)), and two settings of `formulaOf`:

- `drops: ["note"]` names the keys an earlier version gave and this one does not. A row that has one is read without it.
- `upgrade: (row) => row` rewrites a stored row by hand, before it is validated. It is called for every row that is read, so it returns one that is in shape already as it is. An entity with a formula that has one cannot have `patch` nor `patchMany`, which write without reading the row.

A later version keeps them: without the `fill`, the `renamedFrom`, the `drops` or the `upgrade` of the one before, a row nobody rewrote yet can no longer be read, and `upgrade-formula` says so.

`app.migrate` writes the rows in the new shape, as for a change of your own. In a database with columns, the columns change with a migration first.

## Taking a formula out

[`afora remove publishable --from Post`](cli.md#afora-remove) takes the use cases of the formula, their routes, its options, indexes, events and jobs out of the entity. Its keys stay, as the record plugins they come from, and so does their data. `--drop-keys` takes the keys out as well, and gives the entity a `schemaVersion`, so that the rows which still have them are read without them. The data itself stays stored: where rows are documents, `app.migrate({ mode: "apply", destructive: true })` removes it.

**In a database with columns, drop the columns yourself.** With `@afora/drizzle`, no command and no `app.migrate` touches the columns of the keys that went. Until a migration of yours drops them:

- the values stay in the table, a password hash of `authenticatable` too, and are read again if the formula is applied again;
- a column that is `NOT NULL`, such as the one of `ownerId`, refuses every new row.

So write the migration before you deploy: `ALTER TABLE posts DROP COLUMN owner_id`, or `ALTER COLUMN owner_id DROP NOT NULL` to keep the values, with the names your table has.

**Keys that stay are no longer in the lock.** When the formula was of a package, its record plugin still comes from there, and a later version of the package may change those keys. `afora check` does not tell: read what changed before you update it, or take the keys out with `--drop-keys`. The same holds for what [`afora eject`](cli.md#afora-eject) writes out.

The command says what the operations that stay lose, such as the `owner` of an `update`, before anything else. It names what is code and has no replacement, and refuses a removal that would leave the spec invalid.

## Conflicts

A formula never replaces what you wrote. What it gives and something else already has throws `FormulaConflict`, with the `formula`, the `part`, its `name` and the `owner`:

| What                                                                                                     | When                                                              |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| A key, a member or a record plugin the entity has; a part, or an option of an operation other than `access`, of two formulas | `entityOf`                                                        |
| An index of the same name, or on the same keys and order                                                 | `repositoryOf`                                                    |
| An operation or a route of the command, or the access of one operation, also when the objects are spread                                 | `commandOf`                                                       |
| A use case, a job, a subscription or a view of the same name                                             | `applicationOf`                                                   |
| An event of the same name                                                                                | The first time the events are read, `applicationOf` at the latest |

You can still write a standard operation by hand and spread the rest, `{ ...resourceOf(Posts, options)(ctx), create: ctx.create(Posts, { ... }) }`, unless a formula adds options to that operation. They would be lost without a word, so a command with such an operation written by hand is refused, with or without a `resourceOf` beside it, unless it has the same options (of `omit`, at least the same keys). Data is compared by what it says, and a function or a class, as a `before`, an exception of `errors` or `throws`, or a repository of `dependencies`, has to be the very one the formula gives. To give it others, leave them out of the entity first, with `{ use, without: ["create"] }`, which `keeps` of the formula can forbid. The same goes for a use case of a formula. A use case you write with `useCaseOf` is yours: a formula does not reach it. One given straight to `applicationOf({ useCases })` is trusted code, which no command checks.

## In afora.json

`"formulas": ["publishable"]` in an entity and `"resources"` in a command say the same in a spec. See [Formulas and resources](afora-json.md#formulas-and-resources).

## Declaring a formula

```ts
import { blueprintOf, entityOf, recordOf, recordPluginOf } from "@afora/core";
import { formulaOf, formulasOf } from "@afora/core/experimental";

const Pinnable = recordPluginOf(
	"pinnable",
	class extends recordOf(
		blueprintOf((ctx) => ({ pinned: ctx.optional.boolean })),
	) {
		pin(): this {
			return this.set("pinned", true);
		}
	},
);

const pinnable = formulaOf("pinnable", {
	version: "1.0.0",
	description: "A flag that keeps an entity at the top.",
	plugins: [Pinnable],
	indexes: { byPinned: { where: ["pinned"], orderBy: "createdAt" } },
});

class Note extends entityOf(
	blueprintOf((ctx) => ({ body: ctx.text })),
	{
		formulas: [pinnable],
	},
) {}

new Note({ body: "Hi" }).pin().pinned; // true
formulasOf(Note); // [{ name: "pinnable", version: "1.0.0" }]
```

- **Use cases.** Each is `{ plugin, options?, route?, access? }`. `plugin` is one made by `useCasePluginOf`, or the name of one the command has, as `"publish"`: a name brings no use case into a bundle that only has the entity. The `path` of `route` comes after that of the resource. A use case cannot take the name of an operation of `resourceOf`, nor of a key of `access`. One made by the plugin of a standard operation, such as a `listByTitle` made by `"list"`, is named after its part, `ListByTitlePost`, unless its options have a `name`, so it goes beside that operation. It has the options the formulas of the entity add to that operation, so the owner another formula asks for holds there too. Its own options win over those of its own formula. One that it and another formula both set is `FormulaConflict`. An `access` of its own that differs from the one another formula gives that operation is refused too, until the resource has an entry for the use case.
- **Operations.** `operations: { create: { ... } }` adds options to a standard operation. It also takes `publish`, `unpublish`, `archive`, `unarchive`, `tag`, `untag`, `restore` and `register`, for the use cases other formulas make with them: that is how `ownable` guards those of `publishable`. The resource decides its `route` and `name`. The types of the operation follow the options, as for one written by hand; where the type of the formula does not tell them, its input is not checked by TypeScript, only when it runs.
- **Events and views** are functions of the class of the entity, since they name it.
- **`carriesOwner: true`** (experimental) says that the formula holds the owner itself on an entity with [`ownable`](#ownable): each use case, job, subscription and view it gives changes and reads a row only as its owner may, or is one the owner is not asked of, such as an index the application keeps. Without it, `ownable` refuses them. It is data, so a package says it too. afora does not check what the code does: a formula that says so wrongly gives others the rows, and that is the fault of the formula.
- **Names.** Each part has a name of its own in the formula, whatever its kind, so that `without` can tell it. `keeps` lists those that `without` may not drop and `replace` may not take the place of, each a part the formula gives every entity it is applied to. As an object it says why, `keeps: { publish: "it signs the row" }`, and `{ reason, omittable: true }` marks one that may be left out, and not replaced.

### From a package

A package exports its formulas in a catalog, and an entity picks one from its `context`, beside the standard ones:

```ts
import { blueprintOf, entityOf } from "@afora/core";
import { formulaCatalogOf, formulaOf, formulaOption } from "@afora/core/experimental";

// What a package such as "afora-formula-ranked" exports.
const RankedFormulas = formulaCatalogOf(
	formulaOf("ranked", {
		options: { by: { type: "key", kinds: ["text"] } },
		indexes: { byRank: { where: [formulaOption("by")] } },
	}),
);

class Album extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		formulas: (ctx) => [
			ctx.archivable,
			RankedFormulas.context.ranked({ by: "title" }),
		],
	},
) {}
```

`formulaOption("by")` is the value of an option inside a part, for a formula that has no need of `give`. An `afora.json` names a formula of an installed package as it names a standard one, `"formulas": [{ "use": "ranked", "by": "title" }]`, and `afora add`, `explain` and `eject` work on it. The catalog also has its record plugins and use case plugins by name, `RankedFormulas.recordPlugins` and `RankedFormulas.useCasePlugins`: that is what the code of an ejected formula uses.

[`@afora/store`](store.md) is one such package. To write one, see [A package of formulas](writing-a-package.md#a-package-of-formulas).

### Options

A formula with `options` is called with them, and each is checked by its field when the entity is declared. `give` makes parts out of them, and out of the entity: its `model` has the kind and the flags of each key, never a value.

```ts
import { blueprintOf, entityOf, Text } from "@afora/core";
import { formulaCatalogOf, formulaOf } from "@afora/core/experimental";

const Formulas = formulaCatalogOf(
	formulaOf("ranked", {
		options: { by: { type: "value", field: Text } },
		give: (model, { by }) => ({
			indexes: {
				byRank: {
					where: [by],
					orderBy: model.has("publishable") ? "publishedAt" : "createdAt",
				},
			},
		}),
	}),
);

class Song extends entityOf(
	blueprintOf((ctx) => ({ genre: ctx.text })),
	{
		formulas: [Formulas.context.ranked({ by: "genre" })],
	},
) {}
```

An option missing, unknown or refused by its field throws `InvalidFormulaOption`. One whose field is sensitive reaches the use cases and parts as a function that gives its value, so that `describe()` does not show it. It may be given as `{ env: "NAME" }`, the variable of the environment that holds it, read when it is used; a call that finds it unset throws `InvalidFormulaOption`. [A spec](afora-json.md#formulas-and-resources) takes it no other way. `entityBuilderOf` takes a catalog as `formulas`, as it takes `plugins`, for an `entityOf` that picks from yours.

### What it requires

A formula that does not fit every entity says what it needs. An entity that lacks it is refused when it is declared, with `FormulaRequirementMissing`, which names the formula, the entity and the requirement:

```ts
import { blueprintOf, entityOf, Ownable } from "@afora/core";
import { formulaOf } from "@afora/core/experimental";

const priced = formulaOf("priced", {
	requires: { keys: { price: "money" }, plugins: ["ownable"] },
	indexes: { byOwner: { where: ["ownerId"] } },
});

class Product extends entityOf(
	blueprintOf((ctx) => ({ price: ctx.money({ currency: "BRL" }) })),
	{ plugins: [Ownable], formulas: [priced] },
) {}
```

| Requirement | What must be true | Checked by |
| --- | --- | --- |
| `keys: { price: "money" }` | The entity, or a plugin of it, has the key, of that kind | `entityOf` |
| `plugins: ["ownable"]` | It applies the record plugin, by itself or through another formula | `entityOf` |
| `unique: ["slug"]` | The key is unique | `entityOf` |
| `tenant: true` | The repository has a `scope` | `repositoryOf` |
| `deletion: "soft"` | The repository keeps what it deletes | `repositoryOf` |

A key of the identity, such as `id` or `createdAt`, is not one to require: every entity has it.

The kinds are `text`, `email`, `integer`, `number`, `money`, `boolean`, `date`, `dateTime`, `object`, `list`, `record`, `entity` and `other`. An integer is also a `number`, and an email also a `text`.

### Options that name keys

An option of type `"key"` holds the name of a key of the entity, and one of type `"keys"` a list of them, each of one of its `kinds`:

```ts
import { blueprintOf, entityOf } from "@afora/core";
import { formulaCatalogOf, formulaOf } from "@afora/core/experimental";

const Formulas = formulaCatalogOf(
	formulaOf("lookedUp", {
		options: { by: { type: "keys", kinds: ["text"] } },
		give: (_model, { by }) => ({
			indexes: Object.fromEntries(
				by.map((key) => [`by_${key}`, { where: [key] }]),
			),
		}),
	}),
);

class City extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, people: ctx.integer })),
	{
		formulas: [Formulas.context.lookedUp({ by: ["name"] })],
	},
) {}
```

A key that does not exist, or is of another kind, is `InvalidFormulaOption`. Picked from the context of an entity builder, `(ctx) => [ctx.lookedUp({ by: ["name"] })]`, it is also a type error. TypeScript tells texts, numbers, amounts of money and booleans apart. A date and an email are texts to it, so one of those in the wrong place is refused only when the entity is declared. The keys are those of the entity itself, not those its plugins add.

### Sensitive keys

A formula that reads, indexes or returns a sensitive key says why, and `describe()` shows it with the formula:

```ts
import { Authenticatable } from "@afora/core";
import { formulaOf } from "@afora/core/experimental";

const accounts = formulaOf("accounts", {
	plugins: [Authenticatable],
	sensitive: { password: "Signs a person in." },
});
```

Without the entry, the formula is refused with `FormulaSensitiveKey`. The check covers its options that name keys, its record plugins, its indexes, jobs, subscriptions and views, also one a view shows under another name, and the options of its use cases and operations. It cannot read code: a `run` function, a plugin of your own or the `from` of an event may use a sensitive key without the formula saying so. Nor does it see an option of a use case named after the key, or a parameter of a route.

## Seeing what a formula gives

**Before.** [`afora add`](cli.md#afora-add) shows what a formula, a standard one or one of an installed package, would give an entity, and writes it only when you confirm. What anyone may call, what gives a caller rights or writes a value the caller does not choose, and what still needs an access come first, and each use case is listed with its options:

```bash
bunx afora add publishable --to Post --dry
```

`afora_spec_upsert` of `@afora/mcp` answers the same list under `formulas` for each write that adds a formula, and with `dry: true` writes nothing.

**After.** [`afora explain Post`](cli.md#afora-explain) lists each part of the entity, and of what serves it, with where it comes from. The generated code has a comment beside `formulas`, and beside each resource, with what each formula gives. [`afora diff`](cli.md#afora-diff) tells an added formula in one line, then the operations it adds or changes.

`formulasOf(Post)` lists the formulas of an entity. `app.describe()` lists them under `entities.Post.formulas`, and gives an `origin` (`{ formula, version, option? }`) to each record plugin, event, index, use case, job, subscription and view that comes from one; `option` is the option of the formula that gave the part, when one did. A standard operation has the `origin` of the first formula that added options to it. `commands.Blog.resources` has the `resourceOf` calls over entities with formulas. An application without formulas has none of these keys.
