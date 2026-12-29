/** `openRouterModel` over simulated exchanges. */
import {
	type OpenRouterModelOptions,
	openRouterModel,
} from "../src/openrouter/model";
import { type Answer, fakeFetch, KEY, MODEL } from "./chat-fake";

/** A model with the alias `fast` over `answers`. */
export function modelOver(
	answers: (Answer | Response)[],
	options: Partial<OpenRouterModelOptions<"fast">> = {},
) {
	const fake = fakeFetch(...answers);
	const model = openRouterModel({
		models: { fast: { id: MODEL } },
		apiKey: KEY,
		fetch: fake.fetch,
		...options,
	});
	return { model, sent: fake.sent };
}
