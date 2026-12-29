# @afora/content

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Content for an [`@afora/core`](../../README.md) application, as [formulas](../../docs/formulas.md): revisions with a published version kept apart from the one being edited, publication at a time, languages published one by one, preview links and a tree of pages. Experimental. The whole guide is in [Content](../../docs/content.md).

```bash
bun add @afora/core @afora/content
# or: npm install @afora/core @afora/content
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module, so it loads on Bun, Node >= 22, browsers and Workers. It needs a provider with transactions and row locks: memory and `@afora/drizzle`, not `@afora/dynamodb`.

## Example

```ts
import { blueprintOf, entityOf, optionalOf } from "@afora/core";
import { ContentFormulas } from "@afora/content";

const { revisioned } = ContentFormulas.context;

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Post", versioned: true, change: ["title"] },
) {}

class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned] },
) {}
```

In an `afora.json` they are `"formulas": ["revisioned"]`, once the package is installed.

## What it gives

| Formula       | On                                         | Use cases                                                                                         |
| ------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `revisioned`  | an entity of revisions, with a key `entry` | `revise`, `revisions`, `revision`, `revert`, `publish`, `unpublish`, `published`, `publishedList` |
| `scheduled`   | the same                                   | `schedule` and its two jobs                                                                       |
| `translated`  | the same                                   | `publishLanguage`, `unpublishLanguage`, `missing`                                                 |
| `previewable` | the same                                   | `previewLink`, `preview`, signed by the service `previewSigner`                                   |
| `tree`        | an entity with a `slug`                    | `addPage`, `children`, `byPath`, `move`, `reorder`, `removePage`                                  |

What it does not do is in [Limits](../../docs/limits.md#content).
