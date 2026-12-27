import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
} from "../../../index";
import { RUNNERS } from "./steps.fixtures";

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "It was refused.",
});

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	{
		name: "Post",
		unique: ["slug"],
		change: ["title"],
		derive: { slug: "title" },
	},
) {}

describe.each(RUNNERS)("derived keys in a try, on %s", (_, { stepsCase }) => {
	test("a create that derives and a change of the source are undone, and the catch derives again (#416, #607)", async () => {
		const Posts = repositoryOf({
			entity: Post,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "findBySlug", "update", "count"],
		});
		const seen: unknown[] = [];
		const see = (post: Post, held: Post) =>
			void seen.push([post.title, post.slug, held.title, held.slug]);
		const write = [
			{ build: Post, values: { title: "$input.title" }, as: "post" },
			{ create: "posts", value: "$post" },
		];
		const Write = stepsCase({
			blueprint: blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text })),
			response: blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.string })),
			dependencies: { posts: Posts },
			errors: [Refused],
			steps: [
				{ find: "posts.findById", args: ["$input.id"], as: "held" },
				{ ensure: "exists", value: "$held", error: Refused },
				{
					try: [
						...write,
						{ change: "$held", key: "title", value: "Changed Title" },
						{ update: "posts", value: "$held" },
						{ run: "see", fn: see, args: ["$post", "$held"] },
						{ ensure: "false", value: true, error: Refused },
					],
					// The slug is unique: free only once the list is undone.
					catch: [{ on: ["Refused"], steps: write }],
				},
				{ return: { title: "$held.title", slug: "$held.slug" } },
			],
		} as never);
		const Writing = commandOf({
			name: "Writing",
			transaction: true,
			useCases: { write: Write },
		} as never) as unknown as {
			run(operation: string, input: object): Promise<object>;
		};
		const { id } = await Posts.create({ title: "First Post" });

		const result = await Writing.run("write", { id, title: "Second Post" });
		// A change of the source does not derive again: the slug was filled once.
		expect(seen).toEqual([
			["Second Post", "second-post", "Changed Title", "first-post"],
		]);
		expect(result).toEqual({ title: "First Post", slug: "first-post" });
		expect((await Posts.findById(id))?.title).toBe("First Post");
		expect((await Posts.findBySlug("second-post"))?.title).toBe("Second Post");
		expect(await Posts.count()).toBe(2);
	});
});
