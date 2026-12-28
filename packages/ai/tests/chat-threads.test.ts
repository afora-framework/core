import { describe, expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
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

	test("its messages come the newest first, and removing it removes them (#676)", async () => {
		const { run, say, repositories } = await chatOf(make());
		const { item } = await run("threadCreate", {}, "ana");
		await say(item.id, 2, "hello", {
			usage: { inputTokens: 3, outputTokens: 1 },
			tools: ["Orders.find"],
		});
		await say(item.id, 1, "hi");
		const { items } = await run("threadMessages", { threadId: item.id }, "ana");
		expect(items.map((each: { text: string }) => each.text)).toEqual([
			"hello",
			"hi",
		]);
		expect(items[0]).toMatchObject({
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

	test("pages of threads and of messages reach every one of them (#676)", async () => {
		const { run, say } = await chatOf(make());
		const made: string[] = [];
		for (let each = 0; each < 5; each++) {
			made.push((await run("threadCreate", {}, "ana")).item.id);
		}
		const id = made[0] as string;
		for (let position = 1; position <= 5; position++) {
			await say(id, position, `m${position}`);
		}
		const all = async (operation: string, input: object) => {
			const found: { id: string; text?: string }[] = [];
			let after: string | undefined;
			do {
				const page = await run(
					operation,
					{ ...input, limit: 2, ...(after ? { after } : {}) },
					"ana",
				);
				expect(page.limit).toBe(2);
				found.push(...page.items);
				after = page.next;
			} while (after);
			return found;
		};
		const threads = await all("threadList", {});
		expect(threads.map((each) => each.id).sort()).toEqual([...made].sort());
		const messages = await all("threadMessages", { threadId: id });
		expect(messages.map(({ text }) => text)).toEqual([
			"m5",
			"m4",
			"m3",
			"m2",
			"m1",
		]);
	});

	test("a page has from 1 to 100, and a cursor made up is refused (#676)", async () => {
		const { run } = await chatOf(make());
		const { item } = await run("threadCreate", {}, "ana");
		for (const [operation, input] of [
			["threadList", { limit: 0 }],
			["threadList", { limit: 101 }],
			["threadList", { after: "made up" }],
			["threadMessages", { threadId: item.id, limit: 101 }],
			["threadMessages", { threadId: item.id, after: "made up" }],
		] as const) {
			const error = await run(operation, input, "ana").catch(
				(caught: unknown) => caught,
			);
			expect(statusOf(error)).toBe(400);
		}
	});

	test("removing a thread is a 409 while it is answered, and can be repeated after a failure (#676)", async () => {
		let down = false;
		const provider = new Proxy(make(), {
			get(target, key) {
				// What a repository removes many rows with.
				if (down && (key === "writeMany" || key === "remove")) {
					return () => Promise.reject(new Error("down"));
				}
				const member = Reflect.get(target, key);
				return typeof member === "function" ? member.bind(target) : member;
			},
		});
		const { run, say, repositories } = await chatOf(provider);
		const { item } = await run("threadCreate", {}, "ana");
		await say(item.id, 1, "hi");
		const mark = (busyUntil: string) =>
			repositories.Threads.patchMany({
				where: { id: item.id },
				set: { busyUntil },
				limit: 1,
			});
		await mark(new Date(Date.now() + 60_000).toISOString());
		const busy = await run("threadDelete", { threadId: item.id }, "ana").catch(
			(caught: unknown) => caught,
		);
		expect(statusOf(busy)).toBe(409);
		expect(await repositories.Lines.findMany({ limit: 10 })).toHaveLength(1);
		await mark("1970-01-01T00:00:00.000Z");
		down = true;
		await expect(
			run("threadDelete", { threadId: item.id }, "ana"),
		).rejects.toThrow();
		down = false;
		expect((await repositories.Threads.findById(item.id)).busyUntil).toBe(
			"1970-01-01T00:00:00.000Z",
		);
		await run("threadDelete", { threadId: item.id }, "ana");
		expect(await repositories.Lines.findMany({ limit: 10 })).toEqual([]);
		expect(await repositories.Threads.findById(item.id)).toBeUndefined();
	});

	test("a place of a thread is taken once (#676)", async () => {
		const { run, say } = await chatOf(make());
		const { item } = await run("threadCreate", {}, "ana");
		await say(item.id, 1, "one");
		await expect(say(item.id, 1, "again")).rejects.toThrow();
	});
});
