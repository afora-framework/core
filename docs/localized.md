# Localized fields

Experimental ([API tiers](api-tiers.md)). A localized field has one value for each language: a title in Portuguese and in English. It is a nested object with one key per language, so validation, masking, storage and schemas treat it as one.

## Declare

The languages are given to a plugin, and `ctx.localizedOf` takes the property each language holds.

```ts
import { blueprintBuilderOf, entityOf, Std } from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";

const I18n = localizedPluginOf({
	default: "pt",
	others: ["en", "es"],
	fallback: { es: ["en"] },
});
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.localizedOf(ctx.text),
		summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
	})),
	{ name: "Post", change: ["title", "summary"] },
) {}
```

The value of `title` is `{ pt: string; en?: string; es?: string }`: the default is required, the others optional. A language that was not declared is refused, with its path.

- A tag is a BCP 47 tag in its canonical case, as `pt-BR`. A duplicate, a fallback to a language that was not declared or a cycle of fallbacks throws `InvalidLanguages`.
- `localizedOf` takes a property of one value: text, string, URL, e-mail, enum, number, boolean. It refuses a list, a blueprint, a record, a file, an optional property (make the localized field optional) and a unique one, so `slug` too.
- `sensitive` applies to every language.

## Update

The standard `update` changes the languages it is given and keeps the others. `null` removes an optional language; `null` for the default is an issue.

<!-- docs:code context
declare const id: string;
declare const UpdatePost: new (input: {
	id: string;
	title: { en?: string; es?: null };
}) => { execute(): Promise<unknown> };
-->
```ts
await new UpdatePost({ id, title: { en: "Hello", es: null } }).execute();
```

Code of your own that calls `change.title(value)` replaces the whole value, as with any key, and so do the steps `update` and `patch`.

## Read in one language

An operation served over HTTP whose response has a localized field takes `?lang=`: each localized field is then the value of that language, else of the first of its fallbacks that has one, else of the default. `Content-Language` lists the languages that were used, so a fallback shows.

- A declared tag is found by the lookup of RFC 4647, so `en-US` finds `en`; a tag that finds none gets the default.
- A `lang` that is not a well-formed tag is a 400, answered before authentication.
- With the output option `languages: { negotiate: true }`, `Accept-Language` is read too, when there is no `lang`, and the answer has `Vary: Accept-Language`. It is off by default: a browser always sends the header.
- An operation whose input already has a key `lang` keeps `?lang` for it; `negotiate` still works.
- Without any of these, the response has every language. Server-sent streams, WebSocket and MCP always give every language.

In the [OpenAPI document](openapi.md), each localized field of such a response is `oneOf` its object or its value in one language, beside the `lang` parameter and the `Content-Language` header. A record that holds one is written inline there.

`clientOf` takes `lang` for a contract whose response has a localized field, and types the answer in one language. A live call takes none.

<!-- docs:code context
declare const id: string;
declare const api: {
	GetPost(input: { id: string }, options: { lang: string }): Promise<{ title: string }>;
};
-->
```ts
const post = await api.GetPost({ id }, { lang: "en" }); // post.title: string
```

## Query

`where`, `orderBy` and the `indexes` of a repository name one language by a path, `title.pt`, typed and checked against the declared languages.

<!-- docs:code continue -->
```ts
import { inMemoryProvider, repositoryOf } from "@afora/core";

const Posts = repositoryOf({
	entity: Post,
	actions: ["findMany"],
	provider: inMemoryProvider(),
});

await Posts.findMany({ where: { "title.pt": "Olá" }, orderBy: [{ key: "title.pt" }] });
```

A row without a value in that language matches nothing and is ordered as any absent optional value is. There is no fallback in a query.

- `startsWith` and `contains` on a path take `exact: true`: no `text` option names a path.
- `@afora/drizzle` keeps the field in a JSON column and indexes a language as an expression, on SQLite and Postgres. `app.migrate` adds no index to a table that exists, this one included: write it with `drizzle-kit generate`, or a migration of your own.
- `@afora/dynamodb` serves a path as it does a plain key: only what a declared index serves.
- An encrypted localized field is stored as one encrypted text and is not queried. A sensitive one is refused where a plain sensitive key is.

A repository provider of your own reads a path with two helpers of `@afora/core/adapters`: `localizedPathOf(entity, key)` gives the field and the declared language a key such as `title.pt` names, and `valueAt(row, key)` the value a stored row holds for it.

## `afora.json`

```json
{
	"languages": { "default": "pt", "others": ["en"] },
	"entities": {
		"Post": {
			"fields": {
				"title": { "localized": "text" },
				"summary": { "localized": "text", "optional": true }
			}
		}
	}
}
```

`localized` names the type of the value, or gives a `type`, `enum` or `money` field. The generated code declares the plugin once, in `localized.ts`. A spec without `languages` generates what it did before. The served contracts describe a localized field the same way, so the client written from them takes `lang`.

In a spec, an index may name a path. The `where` and `orderBy` of a standard use case and of a step take keys, not paths.

## Change the languages

Adding a language changes no row and needs no `fill`. Removing one is reported by `afora schema check` as a removed key: the value is left out on read, and a backfill deletes it only with `destructive: true`.

## Limits

[Known limits](limits.md#localized-fields).
