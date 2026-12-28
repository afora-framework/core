/** A client that leaves a tool call stops what the call runs. */
import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	resourceOf,
	useCaseOf,
} from "@afora/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ChatFormulas } from "../../ai/src/chat";
import { fakeModel } from "../../ai/src/fake";
import { type McpTools, mcpTools } from "../src/index";

const { conversation, message } = ChatFormulas.context;

const until = async (done: () => boolean) => {
	for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(10);
};

/** Waits until the call is stopped, at most a second. */
function waiting() {
	const seen = { started: false, stopped: false, finished: false };
	const wait = async (signal: AbortSignal | undefined) => {
		seen.started = true;
		await until(() => signal?.aborted === true);
		if (signal?.aborted) seen.stopped = true;
		else seen.finished = true;
	};
	return { seen, wait };
}

async function ordinary() {
	const { seen, wait } = waiting();
	class Slow extends useCaseOf({
		name: "Slow",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ done: ctx.boolean })),
	}) {
		override async execute() {
			await wait(this.signal);
			return { done: true };
		}
	}
	const mcp = outputOf({
		name: "Desk",
		commands: [commandOf({ name: "Work", useCases: { slow: Slow } })],
		pipe: [mcpTools({ name: "desk", version: "1" })],
	}).build() as McpTools;
	return { mcp, seen, name: "work_slow", args: {} };
}

async function chat() {
	const { seen, wait } = waiting();
	const model = fakeModel(async (request) => {
		await wait(request.signal);
		return { text: "Late." };
	});
	class Thread extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Thread", formulas: [conversation] },
	) {}
	class Line extends entityOf(
		blueprintOf(() => ({ thread: Thread })),
		{ name: "Line", formulas: [message({ model: "fast" })] },
	) {}
	const Threads = repositoryOf({
		entity: Thread,
		actions: [
			"findById",
			"findMany",
			"findCursor",
			"create",
			"patchMany",
			"deleteMany",
		],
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
	const app = applicationOf({
		name: "chat",
		commands: { Chat },
		repositories: { Threads, Lines },
		entities: { Thread, Line },
		provider: inMemoryProvider(),
		services: { model: () => model },
		// biome-ignore lint/suspicious/noExplicitAny: an application read by name
	} as never) as any;
	const { item } = await app.commands.Chat.run(
		"threadCreate",
		{},
		{ context: { userId: "ana" } },
	);
	const mcp = outputOf({
		name: "Desk",
		commands: [app.commands.Chat],
		pipe: [
			mcpTools(
				{ name: "desk", version: "1" },
				{ authenticator: () => ({ subject: "ana", scopes: [] }) },
			),
		],
	}).build() as McpTools;
	const name = mcp.tools.find((tool) => tool.operation.endsWith(".messageSend"))
		?.name as string;
	return { mcp, seen, name, args: { threadId: item.id, text: "Hi." } };
}

describe.each([
	["an ordinary use case", ordinary],
	["a message of a conversation", chat],
])("mcpTools, %s and a client that leaves", (_, make) => {
	test("over HTTP, a request that is aborted stops it", async () => {
		const { mcp, seen, name, args } = await make();
		const server = Bun.serve({ port: 0, fetch: mcp.fetch });
		try {
			const leave = new AbortController();
			const request = fetch(server.url, {
				method: "POST",
				signal: leave.signal,
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name, arguments: args },
				}),
			}).catch(() => "left");
			await until(() => seen.started);
			leave.abort();
			expect(await request).toBe("left");
			await until(() => seen.stopped || seen.finished);
			expect(seen).toMatchObject({ stopped: true, finished: false });
		} finally {
			server.stop(true);
		}
	});

	test("a cancelled call stops it", async () => {
		const { mcp, seen, name, args } = await make();
		const [near, far] = InMemoryTransport.createLinkedPair();
		const server = mcp.server();
		await server.connect(far);
		const client = new Client({ name: "test", version: "1" });
		await client.connect(near);
		try {
			const leave = new AbortController();
			const request = client
				.callTool({ name, arguments: args }, undefined, {
					signal: leave.signal,
				})
				.catch(() => "left");
			await until(() => seen.started);
			leave.abort();
			expect(await request).toBe("left");
			await until(() => seen.stopped || seen.finished);
			expect(seen).toMatchObject({ stopped: true, finished: false });
		} finally {
			await client.close();
			await server.close();
		}
	});
});
