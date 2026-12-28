import {
	blueprintOf,
	commandOf,
	contractOf,
	implementationOf,
	outputOf,
} from "@afora/core";
import { clientOf, handlerTransport } from "@afora/core/client";
import { hono } from "@afora/hono";

export const Answer = contractOf({
	name: "Answer",
	blueprint: blueprintOf((ctx) => ({ question: ctx.string })),
	parts: blueprintOf((ctx) => ({ text: ctx.string })),
	response: blueprintOf((ctx) => ({ words: ctx.integer })),
	route: { method: "post", path: "/answer" },
});

export class AnswerQuestion extends implementationOf(Answer) {
	override async *execute() {
		const words = this.input.question.split(" ");
		for (const text of words) {
			yield { text };
		}
		return { words: words.length };
	}
}

export const Chat = commandOf({
	name: "Chat",
	useCases: { answer: AnswerQuestion },
});

export const app = outputOf({
	name: "Api",
	commands: [Chat],
	pipe: [hono()],
}).build();

const api = clientOf({ Answer }, { transport: handlerTransport(app) });

export async function ask(question: string) {
	const call = api.Answer.parts({ question });
	const heard: string[] = [];
	for await (const { text } of call) heard.push(text);
	const { words } = await call.result;
	return { heard, words };
}
