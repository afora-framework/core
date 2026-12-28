import { describe, expect, test } from "bun:test";
import { chatOf, databases } from "./chat.fixtures";

describe.each(databases)("the threads of a chat in $name", ({ make }) => {
	test("a caller makes, lists, reads and renames theirs (#676)", async () => {
		const { run } = await chatOf(make());
		const { item: first } = await run("threadCreate", {}, "ana");
		expect(Object.keys(first).sort()).toEqual([
			"createdAt",
			"id",
			"lastMessageAt",
		]);
		const { item: second } = await run(
			"threadCreate",
			{ title: "Trip" },
			"ana",
		);
		const { items } = await run("threadList", {}, "ana");
		expect(items.map((each: { id: string }) => each.id).sort()).toEqual(
			[first.id, second.id].sort(),
		);
		expect(
			(await run("threadGet", { threadId: second.id }, "ana")).item,
		).toEqual(second);
		const renamed = await run(
			"threadRename",
			{ threadId: first.id, title: "Home" },
			"ana",
		);
		expect(renamed.item).toMatchObject({ id: first.id, title: "Home" });
	});

	test("its messages come the oldest first, and removing it removes them (#676)", async () => {
		const { run, say, repositories } = await chatOf(make());
		const { item } = await run("threadCreate", {}, "ana");
		await say(item.id, 2, "hello", {
			usage: { inputTokens: 3, outputTokens: 1 },
			tools: ["Orders.find"],
		});
		await say(item.id, 1, "hi");
		const { items } = await run("threadMessages", { threadId: item.id }, "ana");
		expect(items.map((each: { text: string }) => each.text)).toEqual([
			"hi",
			"hello",
		]);
		expect(items[1]).toMatchObject({
			position: 2,
			role: "assistant",
			status: "complete",
			usage: { inputTokens: 3, outputTokens: 1 },
			tools: ["Orders.find"],
		});
		await run("threadDelete", { threadId: item.id }, "ana");
		expect(await repositories.Lines.findMany({ limit: 10 })).toEqual([]);
		expect((await run("threadList", {}, "ana")).items).toEqual([]);
	});

	test("a place of a thread is taken once (#676)", async () => {
		const { run, say } = await chatOf(make());
		const { item } = await run("threadCreate", {}, "ana");
		await say(item.id, 1, "one");
		await expect(say(item.id, 1, "again")).rejects.toThrow();
	});
});
