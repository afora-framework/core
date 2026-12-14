# afora-template-package

A property for [afora](https://github.com/afora-framework/core): a value with its own rules, and a blueprint plugin that adds it to `ctx`.

```bash
bun add afora-template-package
# or: npm install afora-template-package
```

## Usage

```ts
import { blueprintBuilderOf, Std } from "@afora/core";
import { aforaTemplatePlugin } from "afora-template-package";

const blueprintOf = blueprintBuilderOf(Std, aforaTemplatePlugin);

const Item = blueprintOf((ctx) => ({
	code: ctx.aforaTemplate,
	name: ctx.text,
}));
```

A property is code the application imports: it has no catalog entry, and an `afora.json` does not name it.

## Develop

```bash
bun install
bun test        # runs propertyContract of @afora/core/testing
bun run build   # tsc, into dist/
```
