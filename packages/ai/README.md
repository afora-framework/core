# @afora/ai

Language models for [afora](https://github.com/afora-framework/core#readme): one contract, `ModelService`, to call a model from a use case by a name of your own. **Experimental.**

`anthropicModel`, from `@afora/ai/anthropic`, calls the models of Anthropic. It was tested against exchanges written from the documentation of the API, not against the service. For another provider you write a `ModelBackend` for `modelOf`. In tests, `fakeModel` answers from a script.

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

With Anthropic, the service is the only change. The key is `ANTHROPIC_API_KEY` of the environment, and the messages, tools and tool results of a call are sent to Anthropic.

<!-- docs:code context
import { anthropicModel } from "@afora/ai/anthropic";
-->
```ts
const model = anthropicModel({ models: { fast: { id: "claude-haiku-5-5" } } });
```

What it does:

- **Output that passes a blueprint,** asked again when it does not.
- **Operations as tools** of the model, with the validation, `access` and masking of a call.
- **Limits** per call, and per caller.
- **A test kit:** `fakeModel` and `modelContract` in `@afora/ai/testing`.

The [guide to language models](../../docs/ai.md) says how each behaves.

`@afora/ai/chat` makes [threads and messages](https://github.com/afora-framework/core/blob/main/docs/chat.md) of your entities (experimental).

## License

MIT
