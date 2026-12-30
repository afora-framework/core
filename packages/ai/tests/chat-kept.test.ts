/** What arrived of an answer is kept, however the call ends. */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { outputOf, resetApplication } from "@afora/core";
import { compileRoutes, sinkOf } from "@afora/core/adapters";
import type { FakeReply } from "../src/fake";
import { fakeModel } from "../src/testing";
import { chatOf, databases } from "./chat.fixtures";

afterEach(() => resetApplication());

const FREE = "1970-01-01T00:00:00.000Z";

interface Served {
	readonly routes: readonly {
		readonly operation: { readonly id: string };
		handle(request: object): Promise<{
			readonly status: number;
			readonly stream?: ReadableStream<Uint8Array>;
		}>;
	}[];
}

describe.each(databases)("what arrived of an answer in $name", ({ make }) => {
	const started = async (script: readonly FakeReply[]) => {
		const model = fakeModel(script);
		const sink = sinkOf({
			name: "test",
			build: (operations, _, context) =>
				compileRoutes(operations, {}, context, {
					source: "test",
					authenticator: () => ({ subject: "ana", scopes: [] }),
				}),
		});
		const chat = await chatOf(make(), model, {}, (Chat) => ({
			outputs: {
				Api: outputOf({ name: "Api", commands: [Chat], pipe: [sink()] }),
			},
		}));
		const { item } = await chat.run("threadCreate", {}, "ana");
		const id = item.id as string;
		const send = (text: string, call?: object) =>
			chat.run("messageSend", { threadId: id, text }, "ana", call);
		const stored = async () =>
			(
				await chat.run("threadMessages", { threadId: id }, "ana")
			).items.toReversed();
		const thread = () => chat.repositories.Threads.findById(id);
		/** A call that was aborted settles after it rejects. */
		const settled = async () => {
			for (let turn = 0; turn < 200; turn++) {
				if ((await thread()).busyUntil === FREE) return;
				await Bun.sleep(1);
			}
			throw new Error("the thread was never freed");
		};
		return { ...chat, model, id, send, stored, thread, settled };
	};

	/** The stored answer is what arrived, marked, and the thread goes on. */
	const goesOn = async (
		chat: Awaited<ReturnType<typeof started>>,
		arrived: string,
	) => {
		await chat.settled();
		const messages = await chat.stored();
		expect(messages).toHaveLength(2);
		expect(messages[1]).toMatchObject({
			position: 2,
			role: "assistant",
			status: "incomplete",
			text: arrived,
		});
		await chat.send("again");
		const sent = chat.model.requests.at(-1)?.messages ?? [];
		expect(sent.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
		expect(sent[1]?.content).toStartWith(arrived);
		expect(sent[1]?.content).toContain("cut off");
		expect(await chat.stored()).toHaveLength(4);
	};

	test("when the model fails after part of it (#676)", async () => {
		const chat = await started([
			{ cut: true, text: "Once upon a time" },
			{ text: "ok" },
		]);
		await expect(chat.send("Tell me")).rejects.toThrow();
		await goesOn(chat, "Once upon a time");
	});

	test("nothing is stored when nothing arrived (#676)", async () => {
		const chat = await started([
			{ error: new Error("down") },
			{ refusal: true },
		]);
		for (const text of ["one", "two"]) {
			await expect(chat.send(text)).rejects.toThrow();
		}
		expect(
			(await chat.stored()).map(({ role }: { role: string }) => role),
		).toEqual(["user", "user"]);
		expect((await chat.thread()).busyUntil).toBe(FREE);
	});

	test("when the call is aborted (#676)", async () => {
		const chat = await started([
			{ hang: true, text: "Half an answer" },
			{ text: "ok" },
		]);
		const abort = new AbortController();
		let arrived = "";
		await expect(
			chat.send("Tell me", {
				signal: abort.signal,
				onPart: ({ text }: { text: string }) => {
					arrived += text;
					if (arrived === "Half an answer") abort.abort();
				},
			}),
		).rejects.toThrow();
		await goesOn(chat, "Half an answer");
	});

	test("when what arrived ends on half a surrogate pair (#893)", async () => {
		const chat = await started([
			{ cut: true, text: "Hi \ud83d" },
			{ text: "ok" },
		]);
		await expect(chat.send("Tell me")).rejects.toThrow();
		await goesOn(chat, "Hi \ufffd");
	});

	test("when onPart throws (#676)", async () => {
		const chat = await started([{ text: "Paris, of course." }, { text: "ok" }]);
		let arrived = "";
		const own = new Error("mine");
		await expect(
			chat.send("Tell me", {
				onPart: ({ text }: { text: string }) => {
					arrived = text;
					throw own;
				},
			}),
		).rejects.toBe(own);
		expect("Paris, of course.").toStartWith(arrived);
		await goesOn(chat, arrived);
	});

	test("when the client leaves, over server-sent events (#676)", async () => {
		const chat = await started([
			{ hang: true, text: "Half an answer" },
			{ text: "ok" },
		]);
		chat.App.start({ replace: true });
		const routes = chat.App.outputs.Api.build() as unknown as Served;
		const route = routes.routes.find(({ operation }) =>
			operation.id.endsWith("messageSend"),
		);
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const body = await request.text();
				const result = await route?.handle({
					param: () => chat.id,
					query: () => ({}),
					header: (name: string) => request.headers.get(name) ?? undefined,
					text: () => body,
					takesStream: true,
					signal: request.signal,
				});
				return new Response(result?.stream, {
					status: result?.status ?? 404,
					headers: { "content-type": "text/event-stream" },
				});
			},
		});
		try {
			const leaving = new AbortController();
			const response = await fetch(server.url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "text/event-stream",
				},
				body: JSON.stringify({ text: "Tell me" }),
				signal: leaving.signal,
			});
			expect(response.status).toBe(200);
			const reader = (response.body as ReadableStream<Uint8Array>).getReader();
			let read = "";
			// The last of the pieces the text comes in.
			while (!read.includes('"er"')) {
				read += new TextDecoder().decode((await reader.read()).value);
			}
			leaving.abort();
			await goesOn(chat, "Half an answer");
		} finally {
			await server.stop(true);
		}
	});

	test("when the client leaves, asking for plain JSON (#676)", async () => {
		const chat = await started([
			{ hang: true, text: "Half an answer" },
			{ text: "ok" },
		]);
		chat.App.start({ replace: true });
		const routes = chat.App.outputs.Api.build() as unknown as Served;
		const route = routes.routes.find(({ operation }) =>
			operation.id.endsWith("messageSend"),
		);
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const body = await request.text();
				const result = await route?.handle({
					param: () => chat.id,
					query: () => ({}),
					header: (name: string) => request.headers.get(name) ?? undefined,
					text: () => body,
					takesStream: true,
					signal: request.signal,
				});
				return new Response("", { status: result?.status ?? 404 });
			},
		});
		try {
			const leaving = new AbortController();
			const call = fetch(server.url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
				},
				body: JSON.stringify({ text: "Tell me" }),
				signal: leaving.signal,
			}).catch(() => {});
			while (chat.model.requests.length === 0) await Bun.sleep(1);
			leaving.abort();
			await call;
			await goesOn(chat, "Half an answer");
		} finally {
			await server.stop(true);
		}
	});

	test("a process that dies in the middle leaves a mark that expires (#676)", async () => {
		const chat = await started([
			{ hang: true, text: "Never stored" },
			{ text: "ok" },
		]);
		const abort = new AbortController();
		const call = chat.send("one", { signal: abort.signal }).catch(() => {});
		try {
			while (chat.model.requests.length === 0) await Bun.sleep(1);
			await expect(chat.send("two")).rejects.toThrow("answering another");
			setSystemTime(new Date(Date.now() + 121_000));
			expect((await chat.send("three")).item.text).toBe("ok");
		} finally {
			setSystemTime();
			abort.abort();
			await call;
		}
	});
});
