/**
 * One application with what content is made of: a tenant, revisions, a
 * schedule, languages, preview links, a tree of pages, images, a sitemap and
 * a feed.
 */
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	optionalOf,
	outputOf,
	repositoryOf,
	resourceOf,
	Std,
	useCaseOf,
} from "@afora/core";
import {
	Delivery,
	deliveriesOf,
	feed,
	localizedPluginOf,
	sitemap,
} from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { ImageFormulas, imagePlugin, imageUrls } from "@afora/storage/images";
import { memoryImageProcessor, memoryStorage } from "@afora/storage/testing";
import { png } from "../../storage/tests/fixtures/images";
import { ContentFormulas, previewSigner } from "../src/index";

const { revisioned, scheduled, translated, previewable, tree } =
	ContentFormulas.context;

const blueprintOf = blueprintBuilderOf(
	Std,
	imagePlugin,
	localizedPluginOf({ default: "pt", others: ["en"] }),
);
const pictured = ImageFormulas.context.illustrated({ image: "cover" });
const Cover = blueprintOf((ctx) => ({
	cover: ctx.optionalOf(
		ctx.image.with({ variants: { thumb: { width: 10 } }, formats: ["png"] }),
	),
})).properties.cover;

class Post extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.text,
		slug: ctx.text,
		title: ctx.localizedOf(ctx.text),
		cover: Cover,
	})),
	{
		name: "Post",
		versioned: true,
		change: ["title", "cover"],
		formulas: [pictured],
	},
) {}
class PostRevision extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.text, entry: optionalOf(Post) })),
	{
		name: "PostRevision",
		formulas: [
			revisioned,
			scheduled({ jobContext: { tenantId: "$input.tenant" } }),
			translated,
			previewable,
		],
	},
) {}
/** A tree is on an entity of its own: it deletes for good, revisions do not. */
class Page extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.text,
		slug: ctx.text,
		title: ctx.text,
		cover: Cover,
	})),
	{
		name: "Page",
		versioned: true,
		change: ["title", "cover"],
		formulas: [tree, pictured],
	},
) {}

const open = { public: true };
const write = { scopes: ["content:write"] };
const author = { ...write, context: { userId: "subject" } };
const each = (access: object, ...names: string[]) =>
	Object.fromEntries(names.map((name) => [name, access]));

/** A PNG the memory processor reads. */
export const photo = (width = 40) =>
	new File([png(width, 20)], "me.png", { type: "image/png" });

export function lifeOf() {
	const clock = manualClock();
	const storage = memoryStorage();
	const processor = memoryImageProcessor();
	const scope = { key: "tenantId", context: "tenantId" } as const;
	const Posts = repositoryOf({
		entity: Post,
		scope,
		deletion: "soft",
		actions: [
			"findById",
			"findMany",
			"findPage",
			"create",
			"update",
			"patch",
			"delete",
		],
	});
	const Revisions = repositoryOf({
		entity: PostRevision,
		scope,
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
	const Pages = repositoryOf({
		entity: Page,
		scope,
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
	const Deliveries = deliveriesOf();
	const context = blueprintOf((ctx) => ({
		tenantId: ctx.text,
		userId: ctx.optional.string,
	}));
	const Blog = commandOf({
		name: "Blog",
		transaction: true,
		context,
		useCases: (ctx) => ({
			...resourceOf(Posts, {
				path: "/posts",
				actions: ["create", "get", "update", "delete"],
				access: each(
					write,
					"create",
					"get",
					"update",
					"delete",
					"setImage",
					"removeImage",
				),
			} as never)(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					...each(author, "revise", "revert"),
					...each(
						write,
						"revisions",
						"revision",
						"publish",
						"unpublish",
						"schedule",
						"publishLanguage",
						"unpublishLanguage",
						"missing",
						"previewLink",
					),
					...each(
						open,
						"published",
						"publishedList",
						"preview",
						"scheduledPublish",
						"scheduledUnpublish",
					),
				},
			} as never)(ctx),
		}),
	});
	const Tree = commandOf({
		name: "Tree",
		transaction: true,
		context,
		useCases: (ctx) =>
			resourceOf(Pages, {
				path: "/pages",
				actions: ["get", "update"],
				names: {
					get: "getPage",
					update: "updatePage",
					setImage: "setPageImage",
					removeImage: "removePageImage",
					makeImageVariants: "makePageVariants",
					discardImage: "discardPageImage",
				},
				access: each(
					write,
					"get",
					"update",
					"addPage",
					"children",
					"byPath",
					"move",
					"reorder",
					"removePage",
					"setImage",
					"removeImage",
				),
			} as never)(ctx),
	});

	/** What the site of one tenant lists: a sitemap takes no context. */
	class SitePosts extends useCaseOf({
		name: "SitePosts",
		access: open,
		blueprint: blueprintOf((ctx) => ({
			offset: ctx.optionalOf(ctx.integer),
		})),
		response: blueprintOf((ctx) => ({
			items: listOf(
				blueprintOf((item) => ({
					slug: item.string,
					title: item.string,
					publishedAt: item.string,
				})),
			),
			total: ctx.integer,
			limit: ctx.integer,
			offset: ctx.integer,
		})),
		dependencies: {},
	}) {
		override async execute() {
			const page = await run("Blog", "a", "publishedList", {
				offset: this.input.offset ?? 0,
			});
			const items = [];
			for (const one of page.items) {
				const { item } = await run("Blog", "a", "get", { id: one.entryId })
					// A deleted entry keeps what was published of it.
					.catch(() => ({ item: { slug: "deleted" } }));
				items.push({
					slug: item.slug,
					title: one.values.title.pt,
					publishedAt: one.publishedAt,
				});
			}
			return { ...page, items };
		}
	}
	const Public = commandOf({ name: "Public", useCases: { posts: SitePosts } });
	const origin = "https://site.example";
	const App = applicationOf({
		name: "site",
		commands: { Blog, Tree, Public },
		entities: { Post, PostRevision, Page, Delivery },
		repositories: { Posts, Revisions, Pages, Deliveries },
		provider: inMemoryProvider(),
		runtime: { clock },
		delivery: { repository: Deliveries },
		services: {
			storage: () => storage,
			imageProcessor: () => processor,
			previewSigner: previewSigner({
				secret: "a secret of 32 characters or more!!",
			}),
		},
		outputs: {
			Sitemap: outputOf({
				name: "Sitemap",
				commands: [Public],
				pipe: [
					sitemap({
						origin,
						maxAge: 0,
						entries: [{ from: "Public.posts", page: "/posts/{slug}" }],
					}),
				],
			}),
			News: outputOf({
				name: "News",
				commands: [Public],
				pipe: [
					feed({
						origin,
						maxAge: 0,
						path: "/feed.json",
						format: "json",
						from: "Public.posts",
						title: "News",
						map: {
							title: "title",
							link: (row) => `/posts/${row.slug}`,
							updated: "publishedAt",
						},
					}),
				],
			}),
		},
	});
	const run = (
		command: "Blog" | "Tree",
		tenantId: string,
		operation: string,
		input: object = {},
		userId?: string,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		// biome-ignore lint/suspicious/noExplicitAny: the operations formulas add are not typed
		(App.commands as any)[command].run(operation, input, {
			context: { tenantId, ...(userId !== undefined && { userId }) },
		});
	/** Every job there is, and those they give rise to. */
	const settle = async () => {
		for (let pass = 0; pass < 4; pass++) await App.deliveries.drain();
	};
	/** Whether every object `cover` names is there. */
	const stored = async (cover: {
		key: string;
		variants: Record<string, { key: string }>;
	}) => {
		const keys = [
			cover.key,
			...Object.values(cover.variants).map((v) => v.key),
		];
		const found = await Promise.all(keys.map((key) => storage.get(key)));
		return found.every((one) => one !== undefined);
	};
	const urls = (cover: never) =>
		imageUrls(cover, {
			field: Cover as never,
			storage,
			publicUrl: "https://cdn.example",
		});
	return { App, run, storage, clock, settle, stored, urls };
}

export type Life = ReturnType<typeof lifeOf>;
