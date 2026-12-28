import type { EventDefinition } from "@afora/core";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	eventOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { ContentFormulas } from "../src/index";

const { revisioned, scheduled } = ContentFormulas.context;

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		body: ctx.optional.string,
		reference: ctx.optional.string,
	})),
	{
		name: "Post",
		versioned: true,
		change: ["title", "body"],
		onUpdate: (): typeof PostChanged => PostChanged,
	},
) {}

const PostChanged: EventDefinition = eventOf("post.changed", Post);

class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned, scheduled({})] },
) {}

export const entities = { Post, PostRevision };

/** A blog over `provider`. */
export function blogOf(
	provider: IRepositoryProvider = inMemoryProvider(),
	deletion: "hard" | "soft" = "hard",
) {
	const clock = manualClock();
	const Posts = repositoryOf({
		entity: Post,
		deletion,
		actions: ["findById", "findMany", "create", "update", "delete"],
	});
	const Revisions = repositoryOf({
		entity: PostRevision,
		relations: [Posts],
		actions: [
			"findById",
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Deliveries = deliveriesOf();
	const events: string[] = [];
	const Blog = commandOf({
		name: "Blog",
		transaction: true,
		events: (raised) => {
			events.push(...raised.map((event) => event.name));
		},
		context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
		useCases: (ctx) => ({
			...resourceOf(Posts, {
				path: "/posts",
				actions: ["create", "get", "update", "delete"],
				access: { public: true },
			})(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					published: { public: true },
					publishedList: { public: true },
				},
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "blog",
		commands: { Blog },
		repositories: { Posts, Revisions, Deliveries },
		entities: { ...entities, Delivery },
		provider,
		runtime: { clock },
		delivery: { repository: Deliveries },
	});
	/** Runs an operation, as `userId` when there is one. */
	const run = async (
		operation: string,
		input: object = {},
		userId?: string,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Blog.run(
			operation as never,
			input as never,
			{ context: userId === undefined ? {} : { userId } } as never,
		);
	/** Runs the jobs that are due: what was scheduled. */
	const jobs = () => App.deliveries.drain();
	return { App, repositories: App.repositories, clock, run, events, jobs };
}

export type Blog = ReturnType<typeof blogOf>;

/** The name and the message of what a call threw; `undefined` for one that ended well. */
export const refusalOf = (call: Promise<unknown>) =>
	call.then(
		() => undefined,
		(error: Error) => error,
	);

/** A post, not published. */
export async function postOf({ run }: Blog, title = "First"): Promise<string> {
	return (await run("create", { title, body: "Draft" })).item.id;
}
