# afora-template-package

A repository provider for [afora](https://github.com/afora-framework/core).

```bash
bun add afora-template-package
# or: npm install afora-template-package
```

## Usage

From code:

```ts
import { repositoryOf } from "@afora/core";
import { aforaTemplateProvider } from "afora-template-package";

const Users = repositoryOf({
	entity: User,
	actions: ["create", "findById"],
	provider: aforaTemplateProvider(),
});
```

From an `afora.json`, once the package is in the dependencies of the project:

```json
{ "provider": { "use": "aforaTemplate" } }
```

`afora check` finds the name through the `"afora"` field of this package's `package.json`.

## Develop

```bash
bun install
bun test        # runs providerContract of @afora/core/testing
bun run build   # tsc, into dist/
```
