# afora-template-package

A service for [afora](https://github.com/afora-framework/core): a client of a system outside the application.

```bash
bun add afora-template-package
# or: npm install afora-template-package
```

## Usage

From code:

```ts
import { applicationOf, useCaseOf } from "@afora/core";
import { AforaTemplate, aforaTemplateService } from "afora-template-package";

class Remember extends useCaseOf({
	name: "Remember",
	blueprint,
	dependencies: { store: AforaTemplate },
}) {
	override async execute() {
		await this.dependencies.store.set("last", this.input.value);
	}
}

const App = applicationOf({
	name: "app",
	useCases: { Remember },
	services: { aforaTemplate: aforaTemplateService({ prefix: "app:" }) },
});
```

From an `afora.json`, once the package is in the dependencies of the project:

```json
{
	"services": {
		"aforaTemplate": { "use": "aforaTemplate", "options": { "prefix": "app:" } }
	}
}
```

`afora check` finds the name through the `"afora"` field of this package's `package.json`.

## Develop

```bash
bun install
bun test        # runs serviceContract of @afora/core/testing
bun run build   # tsc, into dist/
```
