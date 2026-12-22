import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	memoryTracer,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { websocket } from "../src/index";

class Echo extends useCaseOf({
	name: "Echo",
	blueprint: blueprintOf((ctx) => ({ text: ctx.string })),
	response: blueprintOf((ctx) => ({ text: ctx.string })),
}) {
	override async execute() {
		return this.input;
	}
}
const Chat = commandOf({ name: "Chat", useCases: { echo: Echo } });

test("a message is one trace, from the output to the use case (#490)", async () => {
	const tracer = memoryTracer();
	const endpoint = applicationOf({
		name: "chat",
		useCases: { Echo },
		commands: { Chat },
		outputs: {
			Live: outputOf({ name: "Live", commands: [Chat], pipe: [websocket()] }),
		},
		trace: tracer,
	}).outputs.Live.build();
	await endpoint.handle({ id: 1, op: "Chat.echo", input: { text: "hunter2" } });
	expect(
		tracer.spans.map(({ name, parent, status }) => [
			name,
			parent?.name,
			status,
		]),
	).toEqual([
		["output Live Chat.echo", undefined, "ok"],
		["command Chat.echo", "output Live Chat.echo", "ok"],
		["use-case Echo", "command Chat.echo", "ok"],
	]);
	expect(JSON.stringify(tracer.spans)).not.toContain("hunter2");
});
