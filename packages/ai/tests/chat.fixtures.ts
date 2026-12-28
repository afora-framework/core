import { Database } from "bun:sqlite";
import {
	type AnyCommand,
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { drizzleProvider, drizzleTableOf } from "@afora/drizzle";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { ChatFormulas } from "../src/chat";
import type { ModelService } from "../src/index";
import { fakeModel } from "../src/testing";

const { conversation, message } = ChatFormulas.context;

export class Thread extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Thread", formulas: [conversation] },
) {}

class Line extends entityOf(
	blueprintOf(() => ({ thread: Thread })),
	{ name: "Line", formulas: [message({ model: "fast" })] },
) {}

/** A database the chat runs on; `make` gives it empty. */
export interface TestDatabase {
	readonly name: string;
	make(): IRepositoryProvider;
}

export const databases: readonly TestDatabase[] = [
	{ name: "memory", make: () => inMemoryProvider() },
	{
		name: "SQLite",
		make: () =>
			drizzleProvider({
				db: drizzle(new Database(":memory:")),
				tables: {
					ThreadRepository: drizzleTableOf(Thread, { dialect: "sqlite" }),
					LineRepository: drizzleTableOf(Line, { dialect: "sqlite" }),
				},
				migrations: "apply",
				createTables: true,
			}),
	},
];

/** What these tests use of the application. */
interface Applied {
	readonly commands: { readonly Chat: AnyCommand };
	readonly repositories: {
		// biome-ignore lint/suspicious/noExplicitAny: the repositories of the tests
		readonly Threads: any;
		// biome-ignore lint/suspicious/noExplicitAny: the repositories of the tests
		readonly Lines: any;
	};
	migrate(options: { mode: "apply" }): Promise<unknown>;
	start(options: { replace: boolean }): unknown;
	// biome-ignore lint/suspicious/noExplicitAny: the outputs a test declares
	readonly outputs: any;
	// biome-ignore lint/suspicious/noExplicitAny: the description, read by name
	describe(): any;
}

/** A chat over `provider`, with no tenant. */
export async function chatOf(
	provider: IRepositoryProvider = inMemoryProvider(),
	model: ModelService = fakeModel(() => ({ text: "An answer." })),
	options: Partial<Parameters<typeof message>[0]> = {},
	more: (
		Chat: AnyCommand,
		repositories: object,
	) => Readonly<Record<string, unknown>> = () => ({}),
) {
	class Line extends entityOf(
		blueprintOf(() => ({ thread: Thread })),
		{ name: "Line", formulas: [message({ model: "fast", ...options })] },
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
	const App = applicationOf({
		name: "chat",
		commands: { Chat },
		repositories: { Threads, Lines },
		entities: { Thread, Line },
		provider,
		services: { model: () => model },
		...more(Chat, { Threads, Lines }),
	} as never) as unknown as Applied;
	await App.migrate({ mode: "apply" });
	/** Runs an operation, as `userId` when there is one. */
	const run = (
		operation: string,
		input: object = {},
		userId?: string,
		call: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Chat.run(
			operation as never,
			input as never,
			{ context: userId === undefined ? {} : { userId }, ...call } as never,
		);
	/** Stores a message, as a call that answered would have. */
	const say = async (
		threadId: string,
		position: number,
		text: string,
		more: object = {},
	) =>
		App.repositories.Lines.create(
			new Line({
				thread: await App.repositories.Threads.findById(threadId),
				position,
				threadPosition: `${threadId}:${position}`,
				role: position % 2 === 1 ? "user" : "assistant",
				text,
				status: "complete",
				...more,
			} as never),
		);
	return { App, repositories: App.repositories, run, say };
}
