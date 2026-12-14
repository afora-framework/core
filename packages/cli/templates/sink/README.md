# afora-template-package

A sink for [afora](https://github.com/afora-framework/core) that serves the operations of an output over HTTP, with a standard `fetch(request)`.

```bash
bun add afora-template-package
# or: npm install afora-template-package
```

## Usage

From code:

```ts
import { outputOf } from "@afora/core";
import { aforaTemplateSink } from "afora-template-package";

const Api = outputOf({
	name: "Api",
	commands: [Accounts],
	pipe: [aforaTemplateSink({ basePath: "/api" })],
});

const server = Api.build();
const response = await server.fetch(new Request("http://localhost/api/..."));
```

From an `afora.json`, once the package is in the dependencies of the project:

```json
{
	"outputs": {
		"Api": {
			"commands": ["Accounts"],
			"pipe": [{ "sink": "aforaTemplate", "options": { "basePath": "/api" } }]
		}
	}
}
```

`afora check` finds the name through the `"afora"` field of this package's `package.json`.

## Develop

```bash
bun install
bun test        # runs httpProviderContract of @afora/core/testing
bun run build   # tsc, into dist/
```
