# afora-template-package

A formula for [afora](https://github.com/afora-framework/core): what an entity gets by naming it, its keys, methods, use cases and routes together.

```bash
bun add afora-template-package
# or: npm install afora-template-package
```

## Usage

From code:

```ts
import { blueprintOf, entityOf, repositoryOf, resourceOf } from "@afora/core";
import { AforaTemplateFormulas } from "afora-template-package";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Post", formulas: [AforaTemplateFormulas.context.aforaTemplate] },
) {}
```

From an `afora.json`, once the package is in the dependencies of the project:

```json
{
	"entities": {
		"Post": { "fields": { "title": "text" }, "formulas": ["aforaTemplate"] }
	}
}
```

`afora check` finds the name through the `"afora"` field of this package's `package.json`, and `afora add aforaTemplate --to Post` shows what it gives before it writes it.

Formulas are experimental in `@afora/core`, so this package accepts one minor version of it at a time.

## Develop

```bash
bun install
bun test          # runs formulaContract of @afora/core/testing
bun run catalog   # writes the formulas in package.json, after a change to them
bun run build     # tsc, into dist/
```
