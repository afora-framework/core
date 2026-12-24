# Formulas

A behavior is often several declarations: "posts can be published" is a record plugin on the entity, two use cases in a command, their routes, sometimes an index and a job. A formula holds them under one name, and an entity that lists it gets each one where it belongs.

Formulas are experimental: what they are may change in a minor release. `entityOf` takes the standard ones by name; what declares and reads them comes from `@afora/core/experimental`.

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

| Formula       | Record plugin                                                       | Use cases                                                                             |
| ------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `publishable` | `Publishable`: `publishedAt`, `publish`, `unpublish`, `isPublished` | `publish` (`POST {path}/{id}/publish`) and `unpublish` (`POST {path}/{id}/unpublish`) |

The plugins and the use cases stay as they are: an entity that lists `plugins: (ctx) => [ctx.publishable]`, with `ctx.publish(Posts)` in a command, keeps working. `describe()` gives the same for both, but for the name of the formula.

## Where each part goes

| Part                    | Where it goes                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `plugins`               | The entity: its keys, its members and the options of each plugin.                              |
| `events`                | The entity: `onCreate`, `onUpdate`, `onDelete` and `emits`, after its own.                     |
| `indexes`               | Every `repositoryOf` of the entity.                                                            |
| `useCases`              | `resourceOf` over a repository of the entity, under its `path`.                                |
| `operations`            | The standard operations of that `resourceOf`: options added to them.                           |
| `jobs`, `subscriptions` | The application that lists the entity, as `<entity><Name>`: `postPurge` for `purge` on `Post`. |
| `views`                 | The `blueprints` of that application, as `<Entity><Name>`: `PostSummary`.                      |

`resourceOf` is the one door for use cases. A command that only reads `Posts` gets none of them, so no route appears that you did not ask for. With `actions: []`, `resourceOf` gives only those of the formulas. The repository declares the actions they need, as for any standard use case: one it lacks throws `UseCaseUnavailable`.

**Access.** An entry of `access` for an operation, as `publish` above, wins over the access of the formula. When `access` is one declaration for every operation and the formula has another, the command is refused and asks for an entry by operation: neither one is chosen for you. An entry that names no operation is refused too, and one that is `undefined` says nothing.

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

## Conflicts

A formula never replaces what you wrote. What it gives and something else already has throws `FormulaConflict`, with the `formula`, the `part`, its `name` and the `owner`:

| What                                                                                                     | When                                                              |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| A key, a member or a record plugin the entity has; a part, or an option of an operation, of two formulas | `entityOf`                                                        |
| An index of the same name, or on the same keys and order                                                 | `repositoryOf`                                                    |
| An operation or a route of the command, also when the objects are spread                                 | `commandOf`                                                       |
| A use case, a job, a subscription or a view of the same name                                             | `applicationOf`                                                   |
| An event of the same name                                                                                | The first time the events are read, `applicationOf` at the latest |

You can still write a standard operation by hand and spread the rest, `{ ...resourceOf(Posts, options)(ctx), create: ctx.create(Posts, { ... }) }`, unless a formula adds options to that operation. They would be lost without a word, so a command with such an operation written by hand is refused, with or without a `resourceOf` beside it. Leave the options out of the entity first, with `{ use, without: ["create"] }`, which `keeps` of the formula can forbid. The same goes for a use case of a formula. A use case you write with `useCaseOf` is yours: a formula does not reach it.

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

- **Use cases.** Each is `{ plugin, options?, route?, access? }`. `plugin` is one made by `useCasePluginOf`, or the name of one the command has, as `"publish"`: a name brings no use case into a bundle that only has the entity. The `path` of `route` comes after that of the resource. A use case cannot take the name of an operation of `resourceOf`, nor of a key of `access`. One made by the plugin of a standard operation, such as a `listByTitle` made by `"list"`, has the options the formulas of the entity add to that operation, so the owner another formula asks for holds there too. Its own options win over those of its own formula. One that it and another formula both set is `FormulaConflict`.
- **Operations.** `operations: { create: { ... } }` adds options to a standard operation. The resource decides its `route` and `name`. The types of the operation follow the options, as for one written by hand; where the type of the formula does not tell them, its input is not checked by TypeScript, only when it runs.
- **Events and views** are functions of the class of the entity, since they name it.
- **Names.** Each part has a name of its own in the formula, whatever its kind, so that `without` can tell it. `keeps` lists those `without` may not drop, each a part the formula gives every entity it is applied to.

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

An option missing, unknown or refused by its field throws `InvalidFormulaOption`. `entityBuilderOf` takes a catalog as `formulas`, as it takes `plugins`, for an `entityOf` that picks from yours.

## Seeing what a formula gave

`formulasOf(Post)` lists the formulas of an entity. `app.describe()` lists them under `entities.Post.formulas`, and gives an `origin` (`{ formula, version }`) to each record plugin, event, index, use case, job, subscription and view that comes from one. A standard operation has the `origin` of the first formula that added options to it. `commands.Blog.resources` has the `resourceOf` calls over entities with formulas. An application without formulas has none of these keys.
