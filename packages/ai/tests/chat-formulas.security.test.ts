/** A thread stays its owner's, and a message its thread's, under other formulas. */
import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resetApplication,
	resourceOf,
	useCasePluginOf,
} from "@afora/core";
import { problemOf, statusOf } from "@afora/core/adapters";
import { formulaOf } from "@afora/core/experimental";
import { RagFormulas } from "../../rag/src/domain";
import { ChatFormulas } from "../src/chat";
import { Thread } from "./chat.fixtures";

const { conversation, message } = ChatFormulas.context;

afterEach(() => resetApplication());

const CALLER = { context: { userId: "subject" } } as const;

async function statusFrom(call: Promise<unknown>): Promise<number> {
	try {
		await call;
		return 200;
	} catch (error) {
		return problemOf(error, { status: statusOf(error) }).status as number;
	}
}

/** A thread with `formulas` besides `conversation`, served whole. */
// biome-ignore lint/suspicious/noExplicitAny: the formulas of each case
async function served(
	formulas: (ctx: any) => readonly unknown[],
	more: readonly string[] = [],
	settings: object = {},
) {
	class Topic extends entityOf(
		blueprintOf((ctx) => ({ topic: ctx.optional.text })),
		{
			name: "Topic",
			// biome-ignore lint/suspicious/noExplicitAny: the formulas of each case
			formulas: ((ctx: any) => [conversation, ...formulas(ctx)]) as any,
		},
	) {}
	const Topics = repositoryOf({
		entity: Topic,
		actions: [
			"findById",
			"findMany",
			"findPage",
			"create",
			"update",
			...more,
		] as never,
		...settings,
	});
	const Commands = commandOf({
		name: "Topics",
		useCases: resourceOf(Topics, {
			path: "/topics",
			actions: ["create", "get"],
			access: CALLER,
		}) as never,
	});
	const App = applicationOf({
		name: "guarded",
		commands: { Topics: Commands },
		repositories: { Topics },
		entities: { Topic },
		provider: inMemoryProvider(),
	} as never);
	const run = (operation: string, input: object, userId: string) =>
		(
			App as never as { commands: { Topics: { run: Run } } }
		).commands.Topics.run(operation, input, { context: { userId } });
	return { run, Topics, Topic };
}
type Run = (
	operation: string,
	input: object,
	call: object,
	// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
) => Promise<any>;

describe("a formula on a thread carries its owner", () => {
	test.each([
		["publishable", ["publish", "unpublish"]],
		["archivable", ["archive", "unarchive"]],
		["taggable", ["tag", "untag"]],
	] as const)(
		"%s: another caller gets a 404 (#676)",
		async (name, operations) => {
			const { run } = await served((ctx) => [ctx[name]]);
			const { item } = await run("create", { topic: "mine" }, "ana");
			for (const operation of operations) {
				const input = {
					id: item.id,
					...(name === "taggable" && { tags: ["x"] }),
				};
				expect(await statusFrom(run(operation, input, "bia"))).toBe(404);
				expect(await statusFrom(run(operation, input, "ana"))).toBe(200);
			}
		},
	);

	test("searchable: a search finds only the threads of the caller (#676)", async () => {
		const { run } = await served(
			(ctx) => [ctx.searchable({ keys: ["topic"] })],
			["search"],
		);
		await run("create", { topic: "harbour" }, "ana");
		expect((await run("search", { q: "harbour" }, "ana")).items).toHaveLength(
			1,
		);
		expect((await run("search", { q: "harbour" }, "bia")).items).toHaveLength(
			0,
		);
	});

	test("a change written by hand without the owner is refused (#676)", () => {
		class Kept extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Kept",
				// biome-ignore lint/suspicious/noExplicitAny: the context of the entity
				formulas: ((ctx: any) => [conversation, ctx.archivable]) as any,
			},
		) {}
		const Rows = repositoryOf({
			entity: Kept,
			actions: ["findById", "update"],
		});
		// biome-ignore lint/suspicious/noExplicitAny: a use case written by hand
		const useCases: any = (ctx: any) => ({
			archive: ctx.archive(Rows, { access: CALLER }),
		});
		expect(() => commandOf({ name: "Kept", useCases })).toThrow("conversation");
	});
});

const Index = useCasePluginOf("indexThread", {
	description: "Reads a thread by its id.",
	compile: (target) => ({
		name: "IndexThread",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
		dependencies: { rows: target.repository },
		steps: [{ return: {} }],
	}),
});

describe("a formula the chat does not know is refused on a thread", () => {
	/** The chat over a thread that lists `formula` too. */
	const declare = (formula: unknown) => () => {
		class Topic extends entityOf(
			blueprintOf((ctx) => ({ topic: ctx.optional.text })),
			{
				name: "Topic",
				// biome-ignore lint/suspicious/noExplicitAny: a formula of the test
				formulas: [conversation, formula] as any,
			},
		) {}
		class Line extends entityOf(
			blueprintOf(() => ({ thread: Topic })),
			{ name: "Line", formulas: [message({ model: "fast" })] },
		) {}
		const Topics = repositoryOf({
			entity: Topic,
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
			relations: [Topics],
			actions: ["findMany", "findCursor", "create", "deleteMany"],
		});
		commandOf({
			name: "Chat",
			useCases: resourceOf(Lines, {
				path: "/threads",
				actions: [],
			}) as never,
		});
	};

	test.each([
		[
			"a use case",
			formulaOf("pinned", {
				useCases: {
					pin: {
						plugin: Index,
						route: { method: "post", path: "/{id}/pin" },
						access: CALLER,
					},
				},
			}),
		],
		[
			"a standard name over a plugin of its own",
			formulaOf("shelved", { useCases: { archive: { plugin: Index } } }),
		],
		[
			"a subscription that reads the row",
			formulaOf("indexed", {
				useCases: { read: { plugin: Index } },
				subscriptions: { reading: { on: "TopicCreated", run: "read" } },
			}),
		],
		[
			"a job",
			formulaOf("swept", {
				useCases: { sweep: { plugin: Index } },
				jobs: { sweeping: { run: "sweep" } },
			}),
		],
		[
			"a view",
			formulaOf("shown", {
				views: { card: () => blueprintOf((ctx) => ({ title: ctx.text })) },
			}),
		],
	])("%s (#676)", (_, formula) => {
		expect(declare(formula)).toThrow(
			`the formula "${(formula as { name: string }).name}" gives`,
		);
		expect(declare(formula)).toThrow("owner");
	});
});

test("retrievable, of @afora/rag, is refused on a thread (#676)", () => {
	class Topic extends entityOf(
		blueprintOf((ctx) => ({ topic: ctx.optional.text })),
		{
			name: "Topic",
			formulas: [
				conversation,
				RagFormulas.context.retrievable({ text: ["topic"] }),
			],
		},
	) {}
	// Its events keep the writes of many rows out of its repository, which the
	// use cases below do without.
	class Line extends entityOf(
		blueprintOf(() => ({ thread: Topic })),
		{
			name: "Line",
			formulas: [
				{
					use: message({ model: "fast" }),
					without: ["messageSend", "threadRename", "threadDelete"],
				},
			],
		} as never,
	) {}
	const Topics = repositoryOf({
		entity: Topic,
		actions: ["findById", "findMany", "findCursor", "create"],
	});
	const Lines = repositoryOf({
		entity: Line,
		relations: [Topics],
		actions: ["findMany", "findCursor"],
	});
	expect(() =>
		commandOf({
			name: "Chat",
			useCases: resourceOf(Lines as never, {
				path: "/threads",
				actions: [],
			}) as never,
		}),
	).toThrow('the formula "retrievable" gives');
});

describe("the standard delete of a thread is not served", () => {
	const Threads = () =>
		repositoryOf({ entity: Thread, actions: ["findById", "delete"] });

	test("resourceOf names threadDelete (#676)", () => {
		expect(() =>
			commandOf({
				name: "Threads",
				useCases: resourceOf(Threads(), {
					path: "/t",
					actions: ["delete"],
					access: CALLER,
				}) as never,
			}),
		).toThrow("threadDelete");
	});

	test("nor written by hand, with or without the owner (#676)", () => {
		const Rows = Threads();
		for (const options of [
			{ access: CALLER },
			{ access: CALLER, owner: { key: "owner", context: "userId" } },
		]) {
			// biome-ignore lint/suspicious/noExplicitAny: a use case written by hand
			const useCases: any = (ctx: any) => ({
				remove: ctx.delete(Rows, options),
			});
			expect(() => commandOf({ name: "Threads", useCases })).toThrow();
		}
	});
});

describe("a message takes no formula whose use cases cannot know its owner", () => {
	test.each([
		"publishable",
		"archivable",
		"taggable",
		"softDeletable",
		"searchable",
	])("%s is refused (#676)", (name) => {
		const declare = () => {
			class Line extends entityOf(
				blueprintOf((ctx) => ({
					thread: Thread,
					topic: ctx.optional.text,
				})),
				{
					name: "Line",
					// biome-ignore lint/suspicious/noExplicitAny: the formulas of each case
					formulas: ((ctx: any) => [
						message({ model: "fast" }),
						name === "searchable"
							? ctx.searchable({ keys: ["topic"] })
							: ctx[name],
					]) as any,
				},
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
				actions: [
					"findById",
					"findMany",
					"findPage",
					"findCursor",
					"create",
					"update",
					"delete",
					"deleteMany",
					...(name === "softDeletable" ? ["restore"] : []),
					...(name === "searchable" ? ["search"] : []),
				] as never,
				...(name === "softDeletable" && { deletion: "soft" }),
			} as never);
			commandOf({
				name: "Chat",
				useCases: resourceOf(Lines as never, {
					path: "/threads",
					actions: [],
					access: CALLER,
				}) as never,
			});
		};
		expect(declare).toThrow(`the formula "${name}"`);
	});
});

describe("what carries the owner cannot be left out", () => {
	/** An entity that lists the formulas of the chat as `entry` says. */
	const listing = (entry: unknown) => () => {
		class Topic extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Topic", formulas: [entry] as never },
		) {}
		return Topic;
	};

	test.each([
		"create",
		"get",
		"list",
		"update",
		"delete",
		"restore",
		"publish",
		"unpublish",
		"archive",
		"unarchive",
		"tag",
		"untag",
		"register",
		"apiKeyCreate",
		"apiKeyRevoke",
		"search",
	])("conversation without %s is refused (#676)", (part) => {
		expect(listing({ use: conversation, without: [part] })).toThrow(
			`"${part}", which without cannot leave out`,
		);
	});

	test("a use case of message is not replaced by one of the application (#676)", () => {
		const Mine = useCasePluginOf("mine", {
			description: "Another.",
			compile: () => ({
				name: "Mine",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				steps: [{ return: {} }],
			}),
		});
		expect(() => {
			class Line extends entityOf(
				blueprintOf(() => ({ thread: Thread })),
				{
					name: "Line",
					formulas: [
						{
							use: message({ model: "fast" }),
							replace: { threadGet: Mine },
						},
					] as never,
				},
			) {}
			return Line;
		}).toThrow("threadGet");
	});

	test("no refusal of a delete by hand suggests leaving it out (#676)", () => {
		const Rows = repositoryOf({
			entity: Thread,
			actions: ["findById", "delete"],
		});
		let message_ = "";
		try {
			// biome-ignore lint/suspicious/noExplicitAny: a use case written by hand
			const useCases: any = (ctx: any) => ({
				remove: ctx.delete(Rows, { access: CALLER }),
			});
			commandOf({ name: "Threads", useCases });
		} catch (error) {
			message_ = (error as Error).message;
		}
		expect(message_).toContain("delete");
		expect(message_).not.toContain("without");
	});
});

describe("the chat takes no repository that deletes softly", () => {
	test.each(["threads", "messages"])("of the %s (#676)", (which) => {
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
			...(which === "threads" && { deletion: "soft" }),
		} as never);
		class Line extends entityOf(
			blueprintOf(() => ({ thread: Thread })),
			{ name: "Line", formulas: [message({ model: "fast" })] },
		) {}
		const Lines = repositoryOf({
			entity: Line,
			relations: [Threads],
			actions: ["findMany", "findCursor", "create", "deleteMany"],
			...(which === "messages" && { deletion: "soft" }),
		} as never);
		expect(() =>
			commandOf({
				name: "Chat",
				useCases: resourceOf(Lines as never, {
					path: "/threads",
					actions: [],
				}) as never,
			}),
		).toThrow("soft");
	});
});
