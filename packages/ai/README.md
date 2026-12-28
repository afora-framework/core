# @afora/ai

Language models for [afora](https://github.com/afora-framework/core#readme): one contract, `ModelService`, to call a model from a use case by a name of your own. **Experimental.**

It has no adapter for a provider yet: you write one as a `ModelBackend` for `modelOf`. In tests, `fakeModel` answers from a script.

```bash
bun add @afora/ai @afora/core typebox
```

```ts
import { Model } from "@afora/ai";
import { fakeModel } from "@afora/ai/testing";
import { blueprintOf, useCaseOf } from "@afora/core";

class Triage extends useCaseOf({
	name: "Triage",
	blueprint: blueprintOf((ctx) => ({ ticket: ctx.string })),
	response: blueprintOf((ctx) => ({ urgent: ctx.boolean })),
	dependencies: { model: Model },
}) {
	override async execute() {
		const { output } = await this.dependencies.model.generate({
			model: "fast",
			messages: [{ role: "user", content: this.input.ticket }],
			output: blueprintOf((ctx) => ({ urgent: ctx.boolean })),
		});
		return output;
	}
}

export const answer = await Triage.run(
	{ ticket: "The site is down." },
	{ dependencies: { model: fakeModel([{ output: { urgent: true } }]) } },
);
```

What it does:

- **Output that passes a blueprint,** asked again when it does not.
- **Operations as tools** of the model, with the validation, `access` and masking of a call.
- **Limits** per call, and per caller.
- **A test kit:** `fakeModel` and `modelContract` in `@afora/ai/testing`.

The [guide to language models](../../docs/ai.md) says how each behaves.

## License

MIT
