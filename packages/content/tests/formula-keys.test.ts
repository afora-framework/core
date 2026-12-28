/** What `revise` and `addPage` take from an input: what the standard operations take. */
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { Delivery, deliveriesOf, formulaOf } from "@afora/core/experimental";
import { ImageFormulas, imagePlugin } from "@afora/storage/images";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";

const { revisioned, tree } = ContentFormulas.context;

/** A formula nothing of this package knows: one key it keeps, one it fills. */
const sealed = formulaOf("sealed", {
	operations: {
		create: { omit: ["seal"], values: { origin: "desk" } },
		update: { omit: ["seal", "origin"] },
	},
});

const blueprintOf = blueprintBuilderOf(Std, imagePlugin);

const keysOf = () =>
	blueprintOf((ctx) => ({
		slug: ctx.text,
		title: ctx.text,
		seal: ctx.optional.string,
		origin: ctx.optional.string,
		cover: ctx.optionalOf(
			ctx.image.with({ variants: { thumb: { width: 10 } }, formats: ["png"] }),
		),
	}));
const change = ["title", "seal", "origin", "cover"] as const;
const pictured = ImageFormulas.context.illustrated({ image: "cover" });

class Page extends entityOf(keysOf(), {
	name: "Page",
	versioned: true,
	change: [...change],
	formulas: [tree, sealed, pictured],
}) {}
class Post extends entityOf(keysOf(), {
	name: "Post",
	versioned: true,
	change: [...change],
	formulas: [sealed, pictured],
}) {}
class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned] },
) {}

const image = {
	key: "invoices/other/secret.pdf",
	type: "image/png",
	width: 1,
	height: 1,
	state: "ready",
	variants: {},
};

function siteOf() {
	const Pages = repositoryOf({
		entity: Page,
		actions: [
			"findById",
			"findByPath",
			"findMany",
			"findPage",
			"create",
			"update",
			"patch",
			"delete",
		],
	});
	const Posts = repositoryOf({
		entity: Post,
		actions: ["findById", "create", "update", "patch"],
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
	const open = { public: true };
	const write = { scopes: ["content:write"] };
	const Site = commandOf({
		name: "Site",
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Pages, {
				path: "/pages",
				actions: ["create", "update", "get"],
				access: {
					create: write,
					update: write,
					get: write,
					addPage: write,
					children: write,
					byPath: write,
					move: write,
					reorder: write,
					removePage: write,
					setImage: write,
					removeImage: write,
				},
			} as never)(ctx),
			...resourceOf(Posts, {
				path: "/posts",
				actions: ["create", "update"],
				names: {
					create: "createPost",
					update: "updatePost",
					setImage: "setPostImage",
					removeImage: "removePostImage",
					makeImageVariants: "makePostVariants",
					discardImage: "discardPostImage",
				},
				access: {
					create: write,
					update: write,
					setImage: write,
					removeImage: write,
				},
			} as never)(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: { published: open, publishedList: open },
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
		services: {
			storage: () => ({}) as never,
			imageProcessor: () => ({}) as never,
		},
	});
	const run = async (
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Site.run(
			operation as never,
			input as never,
			{ context: {} } as never,
		);
	return { App, run };
}

test("addPage takes the keys the standard create takes, and fills what a formula fills (#677)", async () => {
	const { run } = siteOf();
	for (const [key, value] of Object.entries({
		seal: "mine",
		origin: "mine",
		cover: image,
	})) {
		const input = { slug: "a", title: "A", [key]: value };
		for (const operation of ["create", "addPage"]) {
			expect(statusOf(await refusalOf(run(operation, input)))).toBe(400);
		}
	}
	const { item } = await run("addPage", { slug: "a", title: "A" });
	expect(item.toJSON()).toMatchObject({ path: "a", origin: "desk" });
});

test("revise takes the keys the standard update takes (#677)", async () => {
	const { run } = siteOf();
	const { id } = (await run("createPost", { slug: "a", title: "A" })).item;
	for (const [key, value] of Object.entries({
		seal: "mine",
		origin: "mine",
		cover: image,
	})) {
		expect(
			statusOf(await refusalOf(run("updatePost", { id, [key]: value }))),
		).toBe(400);
		expect(
			statusOf(await refusalOf(run("revise", { entryId: id, [key]: value }))),
		).toBe(400);
	}
	expect((await run("revise", { entryId: id, title: "B" })).item.number).toBe(
		1,
	);
});
