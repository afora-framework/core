# Content

`@afora/content` gives an application content that is edited in one place and read in another: revisions with a published version kept apart from the one being worked on, publication at a time, languages published one by one, links that show a draft, and a tree of pages. It is made of [formulas](formulas.md): you declare the entities and who may do what, and the use cases come with them.

It is experimental, and so are formulas: it may change in any release.

```bash
bun add @afora/core @afora/content
# or: npm install @afora/core @afora/content
```

`@afora/core` and `typebox` are peer dependencies. It loads on Bun, Node >= 22, browsers and Workers. It needs a provider with transactions and row locks: memory and [`@afora/drizzle`](../packages/drizzle/README.md), not `@afora/dynamodb`.

## Revisions

The entry is what editors change. A revision is a copy of the keys it declares, numbered 1, 2, 3, stored on an entity of its own, which has `revisioned` and a key `entry`. Readers read a revision, never the entry: what was not published cannot be read by mistake.

```ts
import { blueprintOf, entityOf, optionalOf, repositoryOf } from "@afora/core";
import { ContentFormulas } from "@afora/content";

const { revisioned, scheduled } = ContentFormulas.context;

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.optional.string })),
	{ name: "Post", versioned: true, change: ["title", "body"] },
) {}

class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned, scheduled({})] },
) {}

const Posts = repositoryOf({
	entity: Post,
	deletion: "soft",
	actions: ["findById", "findMany", "create", "update", "delete"],
});

const Revisions = repositoryOf({
	entity: PostRevision,
	relations: [Posts],
	actions: [
		"findById",
		"findByNumberKey",
		"findByLiveOf",
		"findMany",
		"findPage",
		"create",
		"update",
	],
});
```

The use cases come with the [resource](std-use-cases.md#a-resource-in-one-line) of the revisions, in a command with a transaction:

| Operation                    | Route, under the resource                  | What it does                                                                                      |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `revise`                     | `PUT /{entryId}`                           | Updates the entry, taking the keys the standard `update` takes, and stores what it became as the next revision. |
| `revisions`, `revision`      | `GET /{entryId}/revisions`, `.../{number}` | The revisions of an entry, the newest first, or one.                                              |
| `revert`                     | `POST /{entryId}/revert`                   | Gives the entry the values of an earlier revision, as a new one. A 409 when it cannot give all.   |
| `publish`, `unpublish`       | `POST /{entryId}/publish`, `/unpublish`    | Makes the latest revision, or the one of `number`, the published one, or takes it off.            |
| `published`, `publishedList` | `GET /{entryId}/published`, `/published`   | What readers read. No id of the revision and no author.                                           |

Editing takes the scope `content:write`. `published` and `publishedList` have no default access: a resource has to say who may call them, `{ "public": true }` for a site. They, `preview` and the jobs of a schedule are the only operations of this package that may be public: declaring another one so is refused.

**What a revision holds, and what is read of it.** Keys that formulas add to the entry (`tags` of `taggable`, the date of `publishable`) are not in a revision, so `published`, `preview` and `revert` do not have them; `describe()` lists them. A stored revision is read by the declaration of today: a key or a nested key that is no longer declared, a removed language, and a value its key no longer takes are left out of every answer.

**A key a formula alone writes is not versioned.** The image of [`illustrated`](images.md) is one: a formula keeps it out of `update`, so `revise` does not take it and no revision stores it. `revert` and `publish` leave it as the entry has it, and `published` and `preview` read it from the entry. **So replacing or removing the image changes the published page at once,** with nothing revised nor published.

`revert` writes the keys in `change`. It is a 409 that names the keys when the revision differs from the entry in another one, a reference to an entity included, rather than give half of a revision.

A revision is a copy of the entry, so some entries are refused when the application is declared:

- one with a sensitive or encrypted key, at any depth;
- one that `expires`, since its revisions would stay after it;
- one with an entity inside a blueprint key (hold it by a key of its own);
- one that is `ownable`, whose owner these use cases do not check;
- one whose repository deletes for good: give it `deletion: "soft"`, or no `delete` action. A soft-deleted entry keeps its published revision, and `unpublish` takes it off.

A standard `update` of the entry changes it without storing a revision. Serve `revise` where editors change content.

## Publication at a time

`scheduled` adds `schedule` (`POST /{entryId}/schedule`), which takes `publishAt`, `unpublishAt` and a `number`. It replaces what was scheduled for that revision, and a time left out is cancelled. Without a `number`, a `publishAt` is of the latest revision, an `unpublishAt` alone is of the published one (of the latest when none is), and neither cancels both.

An end stays with what is public: a revision that takes the place of the published one, by hand or by its schedule, gets its `unpublishAt` unless it has one of its own. Publishing a revision by hand cancels what was scheduled for the older ones, so a job that runs late does not bring one back. A job that runs after the whole window publishes nothing and takes off what the window would have taken off. `unpublish` cancels nothing that is scheduled. Two [jobs](jobs.md) do the work, so the application needs `delivery`; with a repository that has a scope, the option `jobContext` says which context they run with.

## Languages

With [localized fields](localized.md) on the entry, `translated` publishes the languages one at a time. The default language goes with the published revision; the others are added with `publishLanguage` and taken off with `unpublishLanguage` (`POST /{entryId}/languages/publish` and `/unpublish`), on the published revision and on the latest one, or on the one of `number`. A new revision keeps what was published. Each revision keeps its own languages: publishing an older one answers those it was published with, one taken off later included.

`published` and `publishedList` answer only the languages that are published, in `languages` and in `values`. `?lang=` picks one, and one that is not published falls back by the chain of the application, among the published ones.

`missing` (`GET /missing`, by page) lists, for each entry, the declared languages a localized key has no value in, a key that was never filled included.

## Preview links

`previewable` gives `previewLink` (`POST /{entryId}/preview-link`, scope `content:write`) a token for one entry, and `preview` (`GET /{entryId}/preview?token=...`, public) answers the draft as it is now, with every language. A link lasts from 60 seconds to 30 days (`expiresIn`, in seconds), a day by default.

The token is signed with HMAC-SHA-256 by the service `previewSigner`, which takes a secret of 32 characters at least:

```ts
import { previewSigner } from "@afora/content";

const services = {
	previewSigner: previewSigner({ secret: { env: "PREVIEW_SECRET" } }),
};
```

A token that ended, was changed, or is of another entry, entity or tenant gets the same 403, and both routes answer with `Cache-Control: no-store`. Nothing is stored, so:

- **A link cannot be taken back before it ends.** Keep it short.
- **There is one secret.** Changing it ends every link given before.
- **The token is in the URL,** where the logs of a proxy or of a server may keep it.

## A tree of pages

`tree` gives an entity with a `slug` a parent, a position among its siblings, a path (`a/b/c`) and a depth. The entity must be `versioned`, its repository not `deletion: "soft"` and with the action `create`, and `slug` out of `change`.

| Operation    | Route             | What it does                                                                                                                             |
| ------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `addPage`    | `POST /add`       | Creates a page under `parent`, at `position`, with its path; without `parent`, at the root. A 404 for no parent, a 409 for a taken path. |
| `children`   | `GET /children`   | The pages under `parent`, or at the root, in order.                                                                                      |
| `byPath`     | `GET /by-path`    | The page of a path.                                                                                                                      |
| `move`       | `POST /{id}/move` | Puts a page under `parent` (`null` is the root), at `position`, with `slug`, and rewrites every path below it, all or nothing.           |
| `reorder`    | `POST /reorder`   | Orders the pages of one parent by the list of all their ids.                                                                             |
| `removePage` | `DELETE /{id}`    | Removes a page with none under it, else a 409.                                                                                           |

Make pages with `addPage`: it takes what the standard `create` takes, so no key a formula keeps out of it (`publishedAt` of `publishable`), besides `parent` and `position`. The standard `create` puts a page at the root, where its slug may be taken. A slug has no `/` and no control character, and a path is at most 1,024 characters (2,048 bytes of UTF-8). `children` and `byPath` answer the pages as they are edited, so they are not public: for a site, write the use case that answers what it may show. `addPage`, `move`, `reorder`, `removePage` and `delete` are not left out with `without`. `move` and `reorder` are a 409 when the tree changed while they ran: read it and ask again. A resource cannot serve the standard `delete` of a tree, which would leave the pages under one without a parent; a `repository.delete` written by hand does not check it either.

A tree and revisions are not of one entity: a tree deletes its pages for good, and revisions need the entry kept.

## In an `afora.json`

With the package installed, its formulas and `previewSigner` are used by name:

```json afora
{
	"version": 1,
	"name": "site",
	"provider": "inMemory",
	"delivery": {},
	"languages": { "default": "pt", "others": ["en"] },
	"services": {
		"previewSigner": {
			"use": "previewSigner",
			"options": { "secret": { "env": "PREVIEW_SECRET" } }
		}
	},
	"entities": {
		"Post": {
			"fields": { "title": { "localized": "text" } },
			"versioned": true,
			"change": ["title"]
		},
		"PostRevision": {
			"fields": { "entry": "Post?" },
			"formulas": ["revisioned", "scheduled", "translated", "previewable"]
		},
		"Page": {
			"fields": { "slug": "text", "title": "text" },
			"versioned": true,
			"change": ["title"],
			"formulas": ["tree"]
		}
	},
	"repositories": {
		"Posts": {
			"entity": "Post",
			"actions": ["findById", "findPage", "create", "update"]
		},
		"PostRevisions": {
			"entity": "PostRevision",
			"relations": ["Posts"],
			"actions": [
				"findById",
				"findByNumberKey",
				"findByLiveOf",
				"findMany",
				"findPage",
				"create",
				"update"
			]
		},
		"Pages": {
			"entity": "Page",
			"actions": [
				"findById",
				"findByPath",
				"findMany",
				"findPage",
				"create",
				"update",
				"delete"
			]
		}
	}
}
```
