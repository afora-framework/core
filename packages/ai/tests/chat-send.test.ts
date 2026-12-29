import { describe, expect, jest, setSystemTime, test } from "bun:test";
import { outputOf } from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import {
	ModelLimitReached,
	type ModelMessage,
	memoryModelBudget,
} from "../src/index";
import { fakeModel } from "../src/testing";
import { chatOf, databases } from "./chat.fixtures";

const contents = (messages: readonly ModelMessage[] = []) =>
	messages.map(({ role, content }) => [role, content]);

/** A call that answers when `open` is called. */
function held() {
	let open!: () => void;
	const gate = new Promise<void>((done) => {
		open = done;
	});
	let started!: () => void;
	const asked = new Promise<void>((done) => {
		started = done;
	});
	const model = fakeModel(async () => {
		started();
		await gate;
		return { text: "Late." };
	});
	return { model, open, asked };
}

describe.each(databases)("messageSend in $name", ({ make }) => {
	const started = async (
		...given: Parameters<typeof chatOf> extends [unknown?, ...infer Rest]
			? Rest
			: never
	) => {
		const chat = await chatOf(make(), ...given);
		const { item } = await chat.run("threadCreate", {}, "ana");
		const send = (text: string, call?: object) =>
			chat.run("messageSend", { threadId: item.id, text }, "ana", call);
		const thread = () => chat.repositories.Threads.findById(item.id);
		const stored = async () =>
			(
				await chat.run("threadMessages", { threadId: item.id }, "ana")
			).items.toReversed();
		return { ...chat, id: item.id as string, send, thread, stored };
	};

	test("stores the message, answers in parts and stores the answer (#676)", async () => {
		const model = fakeModel([{ text: "Paris, of course." }, { text: "Lyon." }]);
		const { send, stored, thread } = await started(model);
		const before = (await thread()).lastMessageAt;
		const parts: { text: string }[] = [];
		const { item } = await send("Capital of France?", {
			onPart: (part: { text: string }) => {
				parts.push(part);
			},
		});
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.map(({ text }) => text).join("")).toBe("Paris, of course.");
		expect(item).toMatchObject({
			position: 2,
			role: "assistant",
			text: "Paris, of course.",
			status: "complete",
			usage: { inputTokens: 10, outputTokens: 5 },
		});
		await send("And the second?");
		expect(contents(model.requests[1]?.messages)).toEqual([
			["user", "Capital of France?"],
			["assistant", "Paris, of course."],
			["user", "And the second?"],
		]);
		expect(
			(await stored()).map((each: { position: number }) => each.position),
		).toEqual([1, 2, 3, 4]);
		expect((await thread()).busyUntil).toBe("1970-01-01T00:00:00.000Z");
		expect((await thread()).lastMessageAt >= before).toBe(true);
	});

	test("sends the last messages only, never one of the assistant first (#676)", async () => {
		const model = fakeModel(() => ({ text: "ok" }));
		const { send } = await started(model, { history: { last: 4 } });
		for (const text of ["one", "two", "three"]) await send(text);
		// The last 4 are ok, two, ok, three: the first of them is dropped.
		expect(contents(model.requests[2]?.messages)).toEqual([
			["user", "two"],
			["assistant", "ok"],
			["user", "three"],
		]);
	});

	test("drops the oldest past maxCharacters, and always sends the new one (#676)", async () => {
		const model = fakeModel(() => ({ text: "ok" }));
		const { send } = await started(model, {
			history: { maxCharacters: 12 },
		});
		await send("aaaaaaaa");
		await send("bbbbbbbb");
		await send("c".repeat(100));
		expect(contents(model.requests[1]?.messages)).toEqual([
			["user", "bbbbbbbb"],
		]);
		expect(contents(model.requests[2]?.messages)).toEqual([
			["user", "c".repeat(100)],
		]);
	});

	test("puts the summary of the thread first when asked, and only then (#676)", async () => {
		for (const summary of [true, false]) {
			const model = fakeModel([{ text: "ok" }]);
			const { send, repositories, id } = await started(model, {
				history: { summary },
			});
			await repositories.Threads.patchMany({
				where: { id },
				set: { summary: "They like tea." },
				limit: 1,
			});
			await send("Hi");
			const sent = model.requests[0]?.messages ?? [];
			expect(sent).toHaveLength(summary ? 2 : 1);
			expect(sent[0]?.content.includes("They like tea.")).toBe(summary);
		}
	});

	test("marks an incomplete message as cut in the history (#676)", async () => {
		const model = fakeModel([{ text: "ok" }]);
		const { send, say, id } = await started(model);
		await say(id, 1, "Tell me");
		await say(id, 2, "Once upon", { status: "incomplete" });
		await send("Go on");
		expect(model.requests[0]?.messages[1]?.content).toStartWith("Once upon");
		expect(model.requests[0]?.messages[1]?.content).toContain("cut off");
	});

	test("a second message while one is answered is a 409, and works after (#676)", async () => {
		const { model, open, asked } = held();
		const { send, stored } = await started(model);
		const first = send("one");
		await asked;
		const error = await send("two").catch((caught: Error) => caught);
		expect((error as Error).name).toBe("ThreadBusy");
		expect(statusOf(error)).toBe(409);
		open();
		await first;
		expect(await stored()).toHaveLength(2);
		await send("three");
		expect(await stored()).toHaveLength(4);
	});

	test("of two messages sent at once, one is answered and one is a 409 (#676)", async () => {
		const { send, stored } = await started();
		const settled = await Promise.allSettled([send("one"), send("two")]);
		const refused = settled.filter(({ status }) => status === "rejected");
		expect(refused).toHaveLength(1);
		expect((refused[0] as PromiseRejectedResult).reason.name).toBe(
			"ThreadBusy",
		);
		expect(await stored()).toHaveLength(2);
	});

	test("removing a thread while it is answered leaves it and its messages (#676)", async () => {
		const { model, open, asked } = held();
		const { send, stored, run, id } = await started(model);
		const call = send("one");
		await asked;
		const error = await run("threadDelete", { threadId: id }, "ana").catch(
			(caught: Error) => caught,
		);
		expect((error as Error).name).toBe("ThreadBusy");
		open();
		await call;
		expect(await stored()).toHaveLength(2);
	});

	test("a call whose mark was taken over keeps its answer, at the next free place (#676)", async () => {
		let open!: () => void;
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		let asked = 0;
		const model = fakeModel(async () => {
			if (asked++ === 0) await gate;
			return { text: `answer ${asked}` };
		});
		const { send, stored, repositories, id } = await started(model);
		const first = send("A");
		while (asked === 0) await Bun.sleep(1);
		await repositories.Threads.patchMany({
			where: { id },
			set: { busyUntil: "2000-01-01T00:00:00.000Z" },
			limit: 1,
		});
		await send("B");
		open();
		await first;
		expect(
			(await stored()).map(
				(each: { position: number; text: string }) =>
					`${each.position} ${each.text}`,
			),
		).toEqual(["1 A", "2 B", "3 answer 2", "4 answer 2"]);
	});

	test.each([
		["many characters of two units", "😀".repeat(20_000), 20_000, "complete"],
		["one at the limit", `${"a".repeat(31_999)}😀`, 32_000, "complete"],
		["one past the limit", `${"a".repeat(31_999)}😀b`, 32_000, "incomplete"],
	] as const)(
		"an answer of %s is counted by characters (#676)",
		async (_, text, kept, status) => {
			const { send, stored } = await started(fakeModel([{ text }]));
			const { item } = await send("go");
			expect(item.status).toBe(status);
			const [, answer] = await stored();
			expect([...answer.text]).toHaveLength(kept);
			expect(answer.text).toBe([...text].slice(0, kept).join(""));
		},
	);

	test("a mark of a process that died expires (#676)", async () => {
		const { send, repositories, id } = await started();
		const mark = (busyUntil: string) =>
			repositories.Threads.patchMany({
				where: { id },
				set: { busyUntil },
				limit: 1,
			});
		await mark(new Date(Date.now() + 60_000).toISOString());
		await expect(send("one")).rejects.toThrow("answering another");
		await mark(new Date(Date.now() - 1).toISOString());
		await send("one");
	});

	test("the mark is renewed while the answer arrives, and is no one else's to end (#676)", async () => {
		const { model, open, asked } = held();
		jest.useFakeTimers();
		try {
			setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
			const { send, thread, repositories, id } = await started(model);
			const call = send("one");
			await asked;
			expect((await thread()).busyUntil).toBe("2026-01-01T00:02:00.000Z");
			// The fake timers move the clock with them.
			jest.advanceTimersByTime(30_000);
			for (let turn = 0; turn < 50; turn++) await Promise.resolve();
			expect((await thread()).busyUntil).toBe("2026-01-01T00:02:30.000Z");
			// Another call took the thread once this mark had expired.
			const theirs = "2030-01-01T00:00:00.000Z";
			await repositories.Threads.patchMany({
				where: { id },
				set: { busyUntil: theirs },
				limit: 1,
			});
			open();
			await call;
			expect((await thread()).busyUntil).toBe(theirs);
		} finally {
			jest.useRealTimers();
			setSystemTime();
		}
	});

	test("a call of the model that fails frees the thread (#676)", async () => {
		const model = fakeModel([{ error: new Error("down") }, { text: "Back." }]);
		const { send } = await started(model);
		await expect(send("one")).rejects.toThrow();
		expect((await send("two")).item.text).toBe("Back.");
	});

	test("an aborted call frees the thread (#676)", async () => {
		const model = fakeModel([
			{ hang: true, text: "Half an answer" },
			{ text: "Back." },
		]);
		const { send, thread } = await started(model);
		const abort = new AbortController();
		await expect(
			send("one", {
				signal: abort.signal,
				onPart: () => abort.abort(),
			}),
		).rejects.toThrow();
		for (let turn = 0; turn < 20; turn++) await Bun.sleep(1);
		expect((await thread()).busyUntil).toBe("1970-01-01T00:00:00.000Z");
		expect((await send("two")).item.text).toBe("Back.");
	});

	test("refuses an empty message and one past 32,000 characters (#676)", async () => {
		const { send, stored } = await started();
		for (const text of ["", "x".repeat(32_001)]) {
			const error = await send(text).catch((caught: Error) => caught);
			expect(statusOf(error)).toBe(400);
		}
		expect(await stored()).toEqual([]);
	});

	const limited = () =>
		fakeModel([{ text: "One." }, { text: "Two." }], {
			limits: {
				calls: { max: 1, per: "subject", window: { hours: 1 } },
			},
			budget: memoryModelBudget(),
			scope: { principal: { subject: "ana", scopes: [] }, context: {} },
		});

	test("a message the limit of the model refuses is not stored (#676)", async () => {
		const model = limited();
		const { send, stored, thread } = await started(model);
		await send("first");
		for (const text of ["again", "again"]) {
			await expect(send(text)).rejects.toBeInstanceOf(ModelLimitReached);
		}
		expect((await stored()).map((each: { text: string }) => each.text)).toEqual(
			["first", "One."],
		);
		expect(model.requests).toHaveLength(1);
		expect((await thread()).busyUntil).toBe("1970-01-01T00:00:00.000Z");
	});

	test("the message is stored before the provider is asked (#676)", async () => {
		let atRequest: string[] = [];
		const model = fakeModel(async () => {
			atRequest = (await chat.stored()).map(
				(each: { text: string }) => each.text,
			);
			return { error: new Error("down") };
		});
		const chat = await started(model);
		await expect(chat.send("one")).rejects.toThrow();
		expect(atRequest).toEqual(["one"]);
		expect(
			(await chat.stored()).map((each: { text: string }) => each.text),
		).toEqual(["one"]);
	});

	// a service of the application may be written by hand: it says nothing of limits
	test("a model service of your own keeps the message, also when it fails (#676)", async () => {
		const failing = {
			...fakeModel([]),
			stream: () => {
				const answer = Promise.reject(new Error("down"));
				answer.catch(() => {});
				return {
					answer,
					[Symbol.asyncIterator]: () => ({ next: () => answer }),
				};
			},
		} as never as ReturnType<typeof fakeModel>;
		const { send, stored } = await started(failing);
		await expect(send("one")).rejects.toThrow();
		expect((await stored()).map((each: { text: string }) => each.text)).toEqual(
			["one"],
		);
	});

	// parts take no idempotency: the client reads the thread before it sends again
	test("the same Idempotency-Key sent twice stores the message twice (#676)", async () => {
		const { App, id, stored } = await started(
			fakeModel([{ text: "One." }, { text: "Two." }]),
		);
		const { operations } = outputOf({
			name: "Api",
			commands: [App.commands.Chat],
		});
		const send = operations.find((each) => each.name === "messageSend");
		expect(send?.idempotent).toBeFalsy();
		for (let times = 0; times < 2; times++) {
			await send?.invoke(
				{ threadId: id, text: "hello" },
				{
					principal: { subject: "ana", scopes: [] },
					idempotencyKey: "one-key",
				},
			);
		}
		expect((await stored()).map((each: { text: string }) => each.text)).toEqual(
			["hello", "One.", "hello", "Two."],
		);
	});
});
