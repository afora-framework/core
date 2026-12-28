/** One use case over both adapters: only the service changes. */
import { expect, test } from "bun:test";
import { Model, type ModelService, type ModelTool } from "@afora/ai";
import { blueprintOf, useCaseOf } from "@afora/core";
import {
	message,
	modelOver as overAnthropic,
	textBlock,
	toolUse,
} from "./anthropic-fake";
import { call, completion } from "./chat-fake";
import { modelOver as overOpenRouter } from "./openrouter-fake";

const Verdict = blueprintOf((ctx) => ({ urgent: ctx.boolean }));

const lookup: ModelTool = {
	name: "customer",
	description: "Who wrote.",
	inputSchema: {
		type: "object",
		properties: { id: { type: "string" } },
		required: ["id"],
	},
	run: async () => ({ content: "a paying customer" }),
};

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
			tools: [lookup],
			output: Verdict,
		});
		return output;
	}
}

const run = (model: ModelService) =>
	Triage.run({ ticket: "The site is down." }, { dependencies: { model } });

test("the same use case runs on the Anthropic and the OpenRouter adapters (#491)", async () => {
	const anthropic = overAnthropic([
		message([toolUse("c1", "customer", { id: "7" })], "tool_use"),
		message([textBlock('{"urgent":true}')]),
	]);
	const openRouter = overOpenRouter([
		completion(
			{ tool_calls: [call("c1", "customer", '{"id":"7"}')] },
			"tool_calls",
		),
		completion({ content: '{"urgent":true}' }),
	]);
	for (const { model, sent } of [anthropic, openRouter]) {
		expect(await run(model)).toEqual({ urgent: true });
		expect(sent).toHaveLength(2);
		expect(JSON.stringify(sent[1]?.body)).toContain("a paying customer");
	}
});
