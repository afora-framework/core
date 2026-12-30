import { afterEach, describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	resetApplication,
	useCaseOf,
} from "@afora/core";
import { compileRoutes, sinkOf } from "@afora/core/adapters";
import { chatToolsOf } from "../src/chat";
import type { FakeReply } from "../src/fake";
import { modelTools } from "../src/index";
import { fakeModel } from "../src/testing";
import { chatOf, databases, Thread } from "./chat.fixtures";

afterEach(() => resetApplication());

class Order extends entityOf(blueprintOf((ctx) => ({ total: ctx.integer }))) {}

const Nothing = blueprintOf(() => ({}));
const Total = blueprintOf((ctx) => ({ total: ctx.integer }));

interface Given {
	readonly Lines: { readonly entity: object };
}

/** What a call of a use case answers over HTTP. */
interface Served {
	readonly routes: readonly {
		readonly operation: { readonly id: string };
		handle(request: object): Promise<{
			readonly status: number;
			readonly stream?: ReadableStream<Uint8Array>;
		}>;
	}[];
}

describe.each(databases)("the tools of a chat in $name", ({ make }) => {
	const started = async (
		script: readonly FakeReply[],
		options: object = { tools: ["Orders.count", "Orders.add"] },
		scopes: readonly string[] = [],
	) => {
		const Orders = repositoryOf({
			entity: Order,
			actions: ["create", "count"],
			provider: inMemoryProvider(),
		});
		class Count extends useCaseOf({
			name: "CountOrders",
			blueprint: Nothing,
			response: Total,
			access: { public: true },
			dependencies: { orders: Orders },
		}) {
			override async execute() {
				return { total: await this.dependencies.orders.count() };
			}
		}
		class Add extends useCaseOf({
			name: "AddOrder",
			blueprint: Total,
			response: Nothing,
			access: { scopes: ["orders:write"] },
			dependencies: { orders: Orders },
		}) {
			override async execute() {
				await this.dependencies.orders.create(new Order(this.input));
				return {};
			}
		}
		const OrderCommand = commandOf({
			name: "Orders",
			useCases: { count: Count, add: Add, other: Count },
		});
		const sink = sinkOf({
			name: "test",
			build: (operations, _, context) =>
				compileRoutes(operations, {}, context, {
					source: "test",
					authenticator: (request) => ({
						subject: request.header("x-user") ?? "ana",
						// "bia" never has one.
						scopes: request.header("x-user") === "bia" ? [] : [...scopes],
					}),
				}),
		});
		const model = fakeModel(script);
		const chat = await chatOf(make(), model, options, (Chat, repositories) => ({
			repositories: { ...repositories, Orders },
			entities: { Thread, Line: (repositories as Given).Lines.entity, Order },
			commands: { Chat, Orders: OrderCommand },
			outputs: {
				Api: outputOf({ name: "Api", commands: [Chat], pipe: [sink()] }),
				Assistant: outputOf({
					name: "Assistant",
					commands: [OrderCommand],
					pipe: [
						modelTools({
							include: ["Orders.count", "Orders.add", "Orders.other"],
						}),
					],
				}),
			},
			services: {
				model: () => model,
				chatTools: chatToolsOf(() => chat.App.outputs.Assistant.build()),
			},
		}));
		chat.App.start({ replace: true });
		const { item } = await chat.run("threadCreate", {}, "ana");
		const id = item.id as string;
		const route = (
			chat.App.outputs.Api.build() as unknown as Served
		).routes.find(({ operation }) => operation.id.endsWith("messageSend"));
		/** Sends a message over HTTP, and gives the status and what was read. */
		const send = async (text: string, user = "ana", thread = id) => {
			const result = await route?.handle({
				param: () => thread,
				query: () => ({}),
				header: (name: string) =>
					({
						"content-type": "application/json",
						accept: "text/event-stream",
						"x-user": user,
					})[name],
				text: () => JSON.stringify({ text }),
				takesStream: true,
			});
			return {
				status: result?.status,
				read: result?.stream ? await new Response(result.stream).text() : "",
			};
		};
		const stored = async () =>
			(
				await chat.run("threadMessages", { threadId: id }, "ana")
			).items.toReversed();
		const orders = (): Promise<number> =>
			(
				chat.App.repositories as unknown as {
					Orders: { count(): Promise<number> };
				}
			).Orders.count();
		return { ...chat, model, send, stored, orders };
	};

	const calls = (name: string, input: object): FakeReply => ({
		toolCalls: [{ id: name, name, input }],
	});
	/** What the model was told a tool answered. */
	const told = (model: { readonly requests: readonly object[] }) =>
		JSON.stringify(model.requests.at(-1));

	test("a tool the caller may not call is refused to the model, and nothing changes (#676)", async () => {
		const chat = await started([
			calls("orders_add", { total: 5 }),
			{ text: "I cannot." },
		]);
		const { status, read } = await chat.send("Add an order");
		expect(status).toBe(200);
		expect(told(chat.model)).toContain("Forbidden");
		expect(await chat.orders()).toBe(0);
		expect(read).toContain('{"tool":"orders_add"}');
	});

	test("one the caller may call runs, and only its name is told and stored (#676)", async () => {
		const chat = await started(
			[calls("orders_add", { total: 987654321 }), { text: "Done." }],
			undefined,
			["orders:write"],
		);
		const { read } = await chat.send("Add an order");
		expect(await chat.orders()).toBe(1);
		expect(read).toContain('{"tool":"orders_add"}');
		expect(read).not.toContain("987654321");
		const [, answer] = await chat.stored();
		expect(answer.tools).toEqual(["orders_add"]);
		expect(JSON.stringify(answer)).not.toContain("987654321");
	});

	test("the tools of each call are those of its own caller (#676)", async () => {
		const chat = await started(
			[
				calls("orders_add", { total: 1 }),
				{ text: "Done." },
				calls("orders_add", { total: 2 }),
				{ text: "No." },
			],
			undefined,
			["orders:write"],
		);
		await chat.send("Add an order");
		const { item } = await chat.run("threadCreate", {}, "bia");
		await chat.send("Add an order", "bia", item.id);
		expect(told(chat.model)).toContain("Forbidden");
		expect(await chat.orders()).toBe(1);
	});

	test("what a tool did is recorded when the answer fails with no text (#676)", async () => {
		const chat = await started(
			[
				calls("orders_add", { total: 5 }),
				{ error: new Error("down") },
				{ text: "ok" },
			],
			undefined,
			["orders:write"],
		);
		await chat.send("Add an order");
		expect(await chat.orders()).toBe(1);
		const [, answer] = await chat.stored();
		expect(answer).toMatchObject({
			role: "assistant",
			status: "incomplete",
			text: "",
			tools: ["orders_add"],
		});
		await chat.send("Did you?");
		const sent = chat.model.requests.at(-1)?.messages ?? [];
		expect(sent.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
		expect(sent[1]?.content).toBe("[This message was cut off before its end.]");
	});

	test("only the operations of the option tools are offered (#676)", async () => {
		const chat = await started(
			[calls("orders_add", { total: 5 }), { text: "No." }],
			{ tools: ["Orders.count"] },
			["orders:write"],
		);
		await chat.send("Add an order");
		expect(chat.model.requests[0]?.tools?.map(({ name }) => name)).toEqual([
			"orders_count",
		]);
		expect(told(chat.model)).toContain("Unknown tool");
		expect(await chat.orders()).toBe(0);
	});

	test("with no option tools, the model has none (#676)", async () => {
		const chat = await started([{ text: "ok" }], {});
		await chat.send("Hi");
		expect(chat.model.requests[0]?.tools ?? []).toEqual([]);
	});

	test("an operation the output has no tool for stores nothing (#676)", async () => {
		const chat = await started([{ text: "ok" }], { tools: ["Orders.drop"] });
		const { status } = await chat.send("Hi");
		expect(status).toBe(500);
		expect(await chat.stored()).toEqual([]);
	});

	test("maxTokens and maxTurns bound a call, 1024 and 5 by default (#676)", async () => {
		const chat = await started([{ text: "ok" }]);
		await chat.send("Hi");
		expect(chat.model.requests[0]?.maxTokens).toBe(1024);

		const bounded = await started(
			[calls("orders_count", {}), { text: "never" }],
			{ tools: ["Orders.count"], maxTokens: 50, maxTurns: 1 },
		);
		await bounded.send("Hi");
		expect(bounded.model.requests).toHaveLength(1);
		expect(bounded.model.requests[0]?.maxTokens).toBe(50);
	});

	test("limits bound the messages of a caller in a window, a 429 (#676)", async () => {
		const chat = await started([{ text: "ok" }, { text: "ok" }], {
			limits: [{ max: 2, window: { hours: 1 } }],
		});
		expect((await chat.send("one")).status).toBe(200);
		expect((await chat.send("two")).status).toBe(200);
		expect((await chat.send("three")).status).toBe(429);
		expect(await chat.stored()).toHaveLength(4);
	});
});

test("a tool that ran while the client was still on an earlier part is recorded (#676)", async () => {
	let ran = 0;
	const tool = {
		name: "orders_add",
		operation: "Orders.add",
		description: "adds",
		inputSchema: { type: "object" },
		run: async () => {
			ran++;
			return { content: "{}" };
		},
	};
	const model = fakeModel([
		{
			text: "Placing your order now.",
			toolCalls: [{ id: "1", name: "orders_add", input: {} }],
		},
		{ hang: true },
	]);
	const chat = await chatOf(
		inMemoryProvider(),
		model,
		{ tools: ["Orders.add"] },
		() => ({
			services: { model: () => model, chatTools: () => [tool] },
		}),
	);
	const { item } = await chat.run("threadCreate", {}, "ana");
	const leaving = new AbortController();
	const call = chat
		.run("messageSend", { threadId: item.id, text: "order it" }, "ana", {
			signal: leaving.signal,
			// The first part is never taken.
			onPart: () => new Promise<void>(() => {}),
		})
		.catch(() => {});
	while (model.requests.length < 2) await Bun.sleep(1);
	leaving.abort();
	await call;
	expect(ran).toBe(1);
	const stored = async () =>
		(await chat.run("threadMessages", { threadId: item.id }, "ana")).items;
	while ((await stored()).length < 2) await Bun.sleep(1);
	expect((await stored())[0]).toMatchObject({
		status: "incomplete",
		tools: ["orders_add"],
	});
});
