import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { problemOf, statusOf } from "@afora/core/adapters";
import { ChatFormulas, formulas } from "../src/chat";
import { fakeModel } from "../src/testing";
import { chatOf, databases } from "./chat.fixtures";

const { conversation, message } = ChatFormulas.context;

/**
 * Every use case the formula gives, read from the formula, so that a new one is
 * in these tables, or in the list of those that take no thread.
 */
const ALL = Object.keys(
	formulas.find(({ name }) => name === "message")?.gives?.useCases ?? {},
);
const OF_NO_THREAD = ["threadCreate", "threadList"];
const OF_A_THREAD = ALL.filter((name) => !OF_NO_THREAD.includes(name));

/** A value for each input a use case of a thread takes. */
const VALUES: Readonly<Record<string, unknown>> = {
	title: "taken",
	text: "taken",
};

/** What no answer may hold. */
const HIDDEN = ["owner", "summary", "busyUntil", "threadPosition"];
const SUMMARY = "a-summary-nobody-reads";

const NOWHERE = "01900000-0000-7000-8000-000000000000";

type Declared = Record<"input" | "response" | "access", unknown>;

type Describable = { describe(): { useCases: Record<string, unknown> } };

/** The inputs the class of `operation` takes, filled, for the thread `threadId`. */
function inputOf(app: Describable, operation: string, threadId: string) {
	const described = Object.entries(app.describe().useCases).find(([name]) =>
		name.toLowerCase().startsWith(operation.toLowerCase()),
	)?.[1] as { input: Record<string, unknown> };
	return Object.fromEntries(
		// A page is the first one, of the default size.
		Object.keys(described.input)
			.filter((key) => key !== "limit" && key !== "after")
			.map((key) => {
				if (key === "threadId") return [key, threadId];
				if (!(key in VALUES)) throw new Error(`no value for "${key}"`);
				return [key, VALUES[key]];
			}),
	);
}

/** The status and the body an HTTP sink answers a call with. */
async function answered(call: Promise<unknown>) {
	try {
		await call;
	} catch (error) {
		const status = statusOf(error);
		return { status, body: problemOf(error, { status }) };
	}
	return { status: 200, body: undefined };
}

test("the table below has every use case of the formula (#676)", () => {
	expect(ALL).toEqual(expect.arrayContaining(OF_NO_THREAD));
	expect(OF_A_THREAD).toEqual(
		expect.arrayContaining([
			"threadGet",
			"threadMessages",
			"threadDelete",
			"threadRename",
		]),
	);
});

describe.each(databases)("access to a thread in $name", ({ make }) => {
	const prepared = async () => {
		const chat = await chatOf(make());
		const { item } = await chat.run("threadCreate", { title: "Mine" }, "ana");
		await chat.say(item.id, 1, "private words");
		await chat.repositories.Threads.patchMany({
			where: { id: item.id },
			set: { summary: SUMMARY },
			limit: 1,
		});
		const untouched = async () => {
			expect(
				(await chat.run("threadGet", { threadId: item.id }, "ana")).item,
			).toMatchObject({ title: "Mine" });
			expect(
				await chat.repositories.Lines.findMany({ limit: 10 }),
			).toHaveLength(1);
		};
		return { ...chat, id: item.id as string, untouched };
	};

	test.each(OF_A_THREAD)(
		"%s: the thread of another is the 404 of one that does not exist (#676)",
		async (operation) => {
			const { App, run, id, untouched } = await prepared();
			const theirs = await answered(
				run(operation, inputOf(App, operation, id), "bia"),
			);
			const none = await answered(
				run(operation, inputOf(App, operation, NOWHERE), "bia"),
			);
			expect(theirs.status).toBe(404);
			expect(theirs).toEqual(none);
			expect(JSON.stringify(theirs.body)).not.toContain("ana");
			await untouched();
		},
	);

	test("the 404 is one body for every use case (#676)", async () => {
		const { App, run, id } = await prepared();
		const bodies = await Promise.all(
			OF_A_THREAD.map(async (operation) =>
				JSON.stringify(
					(await answered(run(operation, inputOf(App, operation, id), "bia")))
						.body,
				),
			),
		);
		expect(new Set(bodies).size).toBe(1);
	});

	test.each(ALL)(
		"%s: a call with no caller reaches nothing (#676)",
		async (operation) => {
			const { App, run, id, untouched } = await prepared();
			const { status } = await answered(
				run(operation, inputOf(App, operation, id)),
			);
			expect(status).toBe(400);
			await untouched();
		},
	);

	test("every use case asks the subject of the token as the caller (#676)", async () => {
		const { App } = await prepared();
		const declared = Object.values<Declared>(App.describe().useCases);
		expect(declared).toHaveLength(ALL.length);
		for (const useCase of declared) {
			expect(useCase.access).toEqual({ context: { userId: "subject" } });
		}
	});

	test("the list of one caller has no thread of another (#676)", async () => {
		const { run } = await prepared();
		expect((await run("threadList", {}, "bia")).items).toEqual([]);
	});

	test.each(ALL)(
		"%s: its answer has no owner, summary or busy mark (#676)",
		async (operation) => {
			const { App, run, id } = await prepared();
			const answer = await run(operation, inputOf(App, operation, id), "ana");
			const text = JSON.stringify(answer ?? {});
			for (const hidden of [...HIDDEN, SUMMARY, '"ana"']) {
				expect(text).not.toContain(hidden);
			}
		},
	);

	test("no use case takes the owner or declares a hidden key in its answer (#676)", async () => {
		const { App, run } = await prepared();
		for (const useCase of Object.values<Declared>(App.describe().useCases)) {
			const declared = JSON.stringify([useCase.input, useCase.response]);
			for (const hidden of HIDDEN) expect(declared).not.toContain(hidden);
		}
		const { status } = await answered(
			run("threadCreate", { owner: "bia" }, "ana"),
		);
		expect(status).toBe(400);
	});
});

const scope = { key: "orgId", context: "orgId" } as const;

class Room extends entityOf(
	blueprintOf((ctx) => ({ orgId: ctx.string })),
	{ name: "Room", formulas: [conversation] },
) {}
class Note extends entityOf(
	blueprintOf((ctx) => ({ orgId: ctx.string, thread: Room })),
	{ name: "Note", formulas: [message({ model: "fast" })] },
) {}

function tenants(of: {
	threads?: { key: string; context: string };
	messages?: { key: string; context: string };
}) {
	const Rooms = repositoryOf({
		entity: Room,
		...(of.threads === undefined ? {} : { scope: of.threads as typeof scope }),
		actions: ["findMany", "findCursor", "create", "patchMany", "deleteMany"],
	});
	const Notes = repositoryOf({
		entity: Note,
		...(of.messages === undefined
			? {}
			: { scope: of.messages as typeof scope }),
		relations: [Rooms],
		actions: ["findMany", "findCursor", "create", "deleteMany"],
	});
	const Chat = commandOf({
		name: "Chat",
		context: blueprintOf((ctx) => ({
			orgId: ctx.string,
			userId: ctx.optional.string,
		})),
		useCases: resourceOf(Notes, { path: "/threads", actions: [] }),
	});
	const App = applicationOf({
		name: "rooms",
		commands: { Chat },
		repositories: { Rooms, Notes },
		entities: { Room, Note },
		provider: inMemoryProvider(),
		services: { model: () => fakeModel(() => ({ text: "An answer." })) },
	} as never) as unknown as Describable & {
		commands: { Chat: { run(...args: unknown[]): Promise<never> } };
	};
	const run = (
		orgId: string,
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Chat.run(operation, input, {
			context: { orgId, userId: "ana" },
		});
	return { App, run };
}

describe("a thread of another tenant", () => {
	test.each(OF_A_THREAD)(
		"%s: is the 404 of one that does not exist, for the same subject (#676)",
		async (operation) => {
			const { App, run } = tenants({ threads: scope, messages: scope });
			const { item } = await run("a", "threadCreate", { title: "Mine" });
			const theirs = await answered(
				run("b", operation, inputOf(App, operation, item.id)),
			);
			const none = await answered(
				run("b", operation, inputOf(App, operation, NOWHERE)),
			);
			expect(theirs.status).toBe(404);
			expect(theirs).toEqual(none);
			expect((await run("b", "threadList")).items).toEqual([]);
			expect(
				(await run("a", "threadGet", { threadId: item.id })).item.title,
			).toBe("Mine");
		},
	);

	test("a message is stored in the tenant of its thread (#676)", async () => {
		const { run } = tenants({ threads: scope, messages: scope });
		const { item } = await run("a", "threadCreate", {});
		await run("a", "messageSend", { threadId: item.id, text: "Hi" });
		const { items } = await run("a", "threadMessages", { threadId: item.id });
		expect(items).toHaveLength(2);
	});

	test("repositories whose tenants are not the same are refused (#676)", () => {
		const message = (of: Parameters<typeof tenants>[0]): string => {
			try {
				tenants(of);
			} catch (error) {
				return (error as Error).message;
			}
			return "accepted";
		};
		expect(message({ threads: scope })).toContain("same scope");
		expect(message({ messages: scope })).toContain("same scope");
		expect(
			message({
				threads: scope,
				messages: { key: "orgId", context: "userId" },
			}),
		).toContain("same scope");
		expect(message({ threads: scope, messages: scope })).toBe("accepted");
	});
});

test("the standard operations over a thread are for its owner only (#676)", async () => {
	const Rooms = repositoryOf({
		entity: Room,
		actions: ["findById", "findPage", "findMany", "create", "update"],
	});
	const Threads = commandOf({
		name: "Threads",
		useCases: resourceOf(Rooms, {
			path: "/rooms",
			actions: ["get", "list", "update"],
		}),
	});
	const App = applicationOf({
		name: "standard",
		commands: { Threads },
		repositories: { Rooms },
		entities: { Room },
		provider: inMemoryProvider(),
	});
	const { id } = await App.repositories.Rooms.create(
		new Room({
			orgId: "a",
			owner: "ana",
			lastMessageAt: "2026-01-01T00:00:00.000Z",
			busyUntil: "1970-01-01T00:00:00.000Z",
		} as never),
	);
	const run = (operation: string, input: object, userId: string) =>
		App.commands.Threads.run(
			operation as never,
			input as never,
			{ context: { userId } } as never,
		);
	for (const [operation, input] of [
		["get", { id }],
		["update", { id, title: "taken" }],
	] as const) {
		expect((await answered(run(operation, input, "bia"))).status).toBe(404);
	}
	expect(JSON.stringify(await run("list", {}, "bia"))).not.toContain(id);
	const mine = await run("get", { id }, "ana");
	expect(JSON.stringify(mine)).toContain(String(id));
	expect(JSON.stringify(mine)).not.toContain('"ana"');
	// The mark of a call is not told: masked, as the owner.
	expect(JSON.stringify(mine)).not.toContain("1970-01-01");
});

test("no input of the standard create and update takes a key the formulas keep (#676)", () => {
	class Talk extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Talk", formulas: [ChatFormulas.context.conversation] },
	) {}
	const Talks = repositoryOf({
		entity: Talk,
		actions: ["findById", "create", "update"],
	});
	const App = applicationOf({
		name: "kept",
		commands: {
			Talks: commandOf({
				name: "Talks",
				useCases: resourceOf(Talks, {
					path: "/talks",
					actions: ["create", "update"],
				}),
			}),
		},
		repositories: { Talks },
		entities: { Talk },
		provider: inMemoryProvider(),
	});
	const described = App.describe() as unknown as {
		readonly useCases: Readonly<Record<string, Declared>>;
	};
	const inputs = Object.values(described.useCases).map(({ input }) =>
		Object.keys(input as object),
	);
	expect(inputs).toHaveLength(2);
	for (const keys of inputs) {
		expect(keys).toContain("title");
		for (const kept of ["owner", "busyUntil", "lastMessageAt", "summary"]) {
			expect(keys).not.toContain(kept);
		}
	}
});
