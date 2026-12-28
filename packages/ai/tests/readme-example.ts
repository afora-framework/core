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
