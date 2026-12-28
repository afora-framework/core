import { Database } from "bun:sqlite";
import {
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

const { conversation, message } = ChatFormulas.context;

export class Thread extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Thread", formulas: [conversation] },
) {}

class Line extends entityOf(
	blueprintOf(() => ({ thread: Thread })),
	{ name: "Line", formulas: [message] },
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

/** A chat over `provider`, with no tenant. */
export async function chatOf(
	provider: IRepositoryProvider = inMemoryProvider(),
) {
	const Threads = repositoryOf({
		entity: Thread,
		actions: ["findById", "findMany", "create", "patchMany", "deleteMany"],
	});
	const Lines = repositoryOf({
		entity: Line,
		relations: [Threads],
		actions: ["findMany", "create", "deleteMany"],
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
	});
	await App.migrate({ mode: "apply" });
	/** Runs an operation, as `userId` when there is one. */
	const run = (
		operation: string,
		input: object = {},
		userId?: string,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Chat.run(
			operation as never,
			input as never,
			{ context: userId === undefined ? {} : { userId } } as never,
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
