import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryLogProvider,
	openapi,
	outputOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { problemOf, statusOf } from "@afora/core/adapters";
import { formulasOf } from "@afora/core/experimental";
import { ChatFormulas, messageSend } from "../src/chat";
import { fakeModel } from "../src/testing";
import { chatOf, Thread } from "./chat.fixtures";

const SYSTEM = "Never-tell-these-instructions.";
const { message } = ChatFormulas.context;

/** A chat with a system prompt, with what it logs and traces. */
async function prompted(model = fakeModel([{ text: "ok" }])) {
	const log = memoryLogProvider();
	const spans: unknown[] = [];
	const chat = await chatOf(undefined, model, { system: SYSTEM }, () => ({
		log: { level: "debug", providers: [log] },
		trace: {
			startSpan: (name: string, attributes: unknown) => {
				spans.push({ name, attributes });
				return {
					setAttributes: (more: unknown) => spans.push(more),
					end: (more: unknown) => spans.push(more),
					fail: (error: unknown) => spans.push(String(error)),
				};
			},
		},
	}));
	const { item } = await chat.run("threadCreate", {}, "ana");
	const send = (text: string, call?: object) =>
		chat.run("messageSend", { threadId: item.id, text }, "ana", call);
	return { ...chat, model, send, log, spans, id: item.id as string };
}

test("the model is given the system prompt, and no part nor answer has it (#676)", async () => {
	const { send, model, run, id } = await prompted();
	const parts: unknown[] = [];
	const answer = await send("Hi", {
		onPart: (part: unknown) => {
			parts.push(part);
		},
	});
	expect(model.requests[0]?.system).toBe(SYSTEM);
	const messages = await run("threadMessages", { threadId: id }, "ana");
	expect(JSON.stringify([answer, parts, messages])).not.toContain(SYSTEM);
});

test("no error has the system prompt (#676)", async () => {
	const { send } = await prompted(
		fakeModel([{ refusal: true }, { error: new Error(SYSTEM) }]),
	);
	for (const text of ["one", "two"]) {
		const error = await send(text).catch((caught: unknown) => caught);
		const problem = problemOf(error, { status: statusOf(error) });
		expect(JSON.stringify(problem)).not.toContain(SYSTEM);
	}
});

test("no log nor trace has the system prompt (#676)", async () => {
	const { send, log, spans } = await prompted(
		fakeModel([{ text: "ok" }, { refusal: true }]),
	);
	await send("one");
	await send("two").catch(() => {});
	expect(log.entries.length).toBeGreaterThan(0);
	expect(spans.length).toBeGreaterThan(0);
	expect(Bun.inspect([log.entries, spans], { depth: 20 })).not.toContain(
		SYSTEM,
	);
});

test("describe() and the formulas of the entity have nothing of the system prompt (#676)", async () => {
	const { App } = await prompted();
	const described = JSON.stringify(App.describe());
	expect(described).toContain('"messageSend"');
	expect(described).not.toContain(SYSTEM);

	class Line extends entityOf(
		blueprintOf(() => ({ thread: Thread })),
		{ name: "Line", formulas: [message({ model: "fast", system: SYSTEM })] },
	) {}
	expect(JSON.stringify(formulasOf(Line))).not.toContain(SYSTEM);
});

test("the served contract has nothing of the system prompt (#676)", () => {
	class Line extends entityOf(
		blueprintOf(() => ({ thread: Thread })),
		{ name: "Line", formulas: [message({ model: "fast", system: SYSTEM })] },
	) {}
	const Threads = repositoryOf({
		entity: Thread,
		actions: ["findMany", "findCursor", "create", "patchMany", "deleteMany"],
	});
	const Lines = repositoryOf({
		entity: Line,
		relations: [Threads],
		actions: ["findMany", "findCursor", "create", "deleteMany"],
	});
	const Chat = commandOf({
		name: "Chat",
		useCases: resourceOf(Lines, { path: "/threads", actions: [] }),
	});
	const built = outputOf({
		name: "Api",
		commands: [Chat],
		pipe: [openapi({ info: { title: "Chat", version: "1" } })],
	}).build();
	const served = JSON.stringify(built);
	expect(served).toContain("/threads/{threadId}/messages");
	expect(served).not.toContain(SYSTEM);
});

test("a command with a transaction refuses messageSend, which answers in parts (#676)", () => {
	const Threads = repositoryOf({
		entity: Thread,
		actions: ["findMany", "findCursor", "create", "patchMany", "deleteMany"],
	});
	class Line extends entityOf(
		blueprintOf(() => ({ thread: Thread })),
		{ name: "Line", formulas: [message({ model: "fast" })] },
	) {}
	const Lines = repositoryOf({
		entity: Line,
		relations: [Threads],
		actions: ["findMany", "findCursor", "create", "deleteMany"],
	});
	expect(() =>
		applicationOf({
			name: "atomic",
			commands: {
				Chat: commandOf({
					name: "Chat",
					transaction: true,
					useCases: resourceOf(Lines, { path: "/threads", actions: [] }),
				}),
			},
			repositories: { Threads, Lines },
			entities: { Thread, Line },
			services: { model: () => fakeModel([]) },
		} as never),
	).toThrow("transaction");
});

test("a system given to the plugin as a text is refused, and is in no error (#676)", async () => {
	const Lines = repositoryOf({
		entity: Plain,
		relations: [
			repositoryOf({
				entity: Thread,
				actions: [
					"findMany",
					"findCursor",
					"create",
					"patchMany",
					"deleteMany",
				],
			}),
		],
		actions: ["findMany", "create"],
	});
	let thrown: unknown;
	try {
		commandOf({
			name: "Chat",
			useCases: {
				send: messageSend.make(
					Lines as never,
					{
						model: "fast",
						system: "SECRET-PROMPT",
						access: { context: { userId: "subject" } },
					} as never,
				),
			},
		});
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toBeInstanceOf(Error);
	expect(Bun.inspect(thrown)).not.toContain("SECRET-PROMPT");
});

test("a system read from a variable that is not set stores nothing (#676)", async () => {
	const chat = await chatOf(inMemoryProvider(), undefined, {
		system: { env: "CHAT_SYSTEM_THAT_IS_NOT_SET" },
	});
	const { item } = await chat.run("threadCreate", {}, "ana");
	await expect(
		chat.run("messageSend", { threadId: item.id, text: "hi" }, "ana"),
	).rejects.toThrow("CHAT_SYSTEM_THAT_IS_NOT_SET");
	expect(await chat.repositories.Lines.findMany({ limit: 9 })).toHaveLength(0);
});

class Plain extends entityOf(
	blueprintOf(() => ({ thread: Thread })),
	{
		name: "Plain",
		formulas: [{ use: message({ model: "fast" }), without: ["messageSend"] }],
	} as never,
) {}
