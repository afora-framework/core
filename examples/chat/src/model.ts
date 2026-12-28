import { anthropicModelService } from "@afora/ai/anthropic";

/** The key is read from ANTHROPIC_API_KEY. The test puts a fake one here. */
export const model = anthropicModelService({
	models: { fast: { id: "claude-haiku-5-5" } },
});
