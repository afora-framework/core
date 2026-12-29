/** Who may write a page does not set what only publishing sets. */
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { Delivery, deliveriesOf, StdFormulas } from "@afora/core/experimental";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";

const { revisioned, scheduled, tree } = ContentFormulas.context;

class Page extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.text, title: ctx.text })),
	{
		name: "Page",
		versioned: true,
		change: ["title"],
		formulas: [tree, StdFormulas.context.publishable],
	},
) {}
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Post",
		versioned: true,
		change: ["title"],
		formulas: [StdFormulas.context.publishable],
	},
) {}
class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned, scheduled({})] },
) {}

test("addPage and revise set no publication: publish has an access of its own (#677)", async () => {
	const Pages = repositoryOf({
		entity: Page,
		actions: [
			"findById",
			"findByPath",
			"findMany",
			"findPage",
			"create",
			"update",
			"delete",
		],
	});
	const Posts = repositoryOf({
		entity: Post,
		actions: ["findById", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: PostRevision,
		relations: [Posts],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Deliveries = deliveriesOf();
	const write = { scopes: ["content:write"] };
	const publisher = { scopes: ["content:publish"] };
	const Site = commandOf({
		name: "Site",
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Pages, {
				path: "/pages",
				actions: ["create"],
				names: { publish: "publishPage", unpublish: "unpublishPage" },
				access: {
					create: write,
					addPage: write,
					children: write,
					byPath: write,
					move: write,
					reorder: write,
					removePage: write,
					publish: publisher,
					unpublish: publisher,
				},
			} as never)(ctx),
			...resourceOf(Posts, {
				path: "/posts",
				actions: ["create"],
				names: {
					create: "createPost",
					publish: "publishPost",
					unpublish: "unpublishPost",
				},
				access: { create: write, publish: publisher, unpublish: publisher },
			} as never)(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					published: { public: true },
					publishedList: { public: true },
					scheduledPublish: { public: true },
					scheduledUnpublish: { public: true },
				},
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "site",
		commands: { Site },
		repositories: { Pages, Posts, Revisions, Deliveries },
		entities: { Page, Post, PostRevision, Delivery },
		delivery: { repository: Deliveries },
		provider: inMemoryProvider(),
	});
	const run = async (
		operation: string,
		input: object,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Site.run(
			operation as never,
			input as never,
			{ context: {} } as never,
		);
	const at = "2020-01-01T00:00:00.000Z";
	for (const operation of ["create", "addPage"]) {
		const call = run(operation, { slug: "a", title: "A", publishedAt: at });
		expect(statusOf(await refusalOf(call))).toBe(400);
	}
	const { item } = await run("addPage", { slug: "a", title: "A" });
	expect(item.publishedAt).toBeUndefined();
	const post = (await run("createPost", { title: "B" })).item;
	for (const extra of [{ publishedAt: at }, { publishAt: at }]) {
		const call = run("revise", { entryId: post.id, ...extra });
		expect(statusOf(await refusalOf(call))).toBe(400);
	}
});
