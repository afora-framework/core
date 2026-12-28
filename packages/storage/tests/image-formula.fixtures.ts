/** An application with an illustrated entity, for the tests of the formula. */
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Key,
	type memoryLogProvider,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import {
	ImageFormulas,
	type ImageProcessor,
	type ImageValue,
	imagePlugin,
} from "@afora/storage/images";
import { memoryImageProcessor, memoryStorage } from "@afora/storage/testing";
import { png } from "./fixtures/images";

/** What the instances of one application share. */
export const world = () => ({
	clock: manualClock(),
	memory: inMemoryProvider(),
});

export function illustratedApp(
	processor: ImageProcessor = memoryImageProcessor(),
	storage = memoryStorage(),
	{ clock, memory } = world(),
	rows: {
		readonly deletion?: "soft";
		readonly expires?: { readonly after: { readonly days: number } };
		/** Ids given by the caller, any text. */
		readonly textIds?: boolean;
		readonly maxBytes?: number;
		readonly maxPixels?: number;
		/** Where the lines of the application go. */
		readonly log?: ReturnType<typeof memoryLogProvider>;
	} = {},
) {
	// Transactions that hold no one back, as those of a database server: the
	// memory one runs one at a time, so nothing would happen during a job.
	const provider = {
		...memory,
		transaction: <Result>(work: (scoped: typeof memory) => Promise<Result>) =>
			work(memory),
	};
	const blueprintOf = blueprintBuilderOf(Std, imagePlugin);
	class Post extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			cover: ctx.optionalOf(
				ctx.image.with({
					variants: {
						thumb: { width: 10, height: 10, fit: "cover" },
						page: { width: 20 },
					},
					formats: ["webp", "jpeg"],
					maxBytes: rows.maxBytes ?? 4000,
					maxPixels: rows.maxPixels ?? 10_000,
				}),
			),
		})),
		{
			name: "Post",
			change: ["title", "cover"],
			...(rows.textIds && { id: Key }),
			...(rows.expires && { expires: rows.expires }),
			formulas: [ImageFormulas.context.illustrated({ image: "cover" })],
		},
	) {}
	const Posts = repositoryOf({
		entity: Post,
		actions: [
			"findById",
			"findMany",
			"patch",
			"create",
			"update",
			"delete",
			...(rows.deletion ? (["restore"] as const) : []),
		],
		...(rows.deletion && { deletion: rows.deletion }),
	});
	const access = { public: true } as const;
	const Blog = commandOf({
		name: "Blog",
		useCases: resourceOf(Posts, {
			path: "/posts",
			actions: ["create", "update", "get", "delete"],
			access: {
				create: access,
				update: access,
				get: access,
				delete: access,
				setImage: access,
				removeImage: access,
			},
		}),
		transaction: true,
	});
	const Deliveries = deliveriesOf();
	const app = applicationOf({
		name: "blog",
		entities: { Post, Delivery },
		repositories: { Posts, Deliveries },
		commands: { Blog },
		provider: provider as typeof memory,
		runtime: { clock },
		...(rows.log && { log: { providers: [rows.log] } }),
		delivery: { repository: Deliveries },
		services: {
			storage: () => storage,
			imageProcessor: () => processor,
		},
	});
	// biome-ignore lint/suspicious/noExplicitAny: the operations a formula adds are not typed
	const run = (operation: string, input: object): Promise<any> =>
		// biome-ignore lint/suspicious/noExplicitAny: as above
		(app.commands.Blog.run as any)(operation, input);
	const create = async (id?: string): Promise<string> =>
		(await run("create", { title: "Hi", ...(id !== undefined && { id }) })).item
			.id;
	const coverOf = async (id: string): Promise<ImageValue | undefined> =>
		(await app.repositories.Posts.findById(id))?.toJSON().cover as
			| ImageValue
			| undefined;
	const setImage = (id: string, file: Blob = photo()) =>
		run("setImage", { id, file });
	const drain = () => app.deliveries.drain();
	/** Past the lease of a job and any wait between attempts. */
	const later = () => clock.advance(2 * 60 * 60 * 1000);
	/** Every delivery there is, and those they give rise to. */
	const settle = async () => {
		for (let pass = 0; pass < 3; pass++) await drain();
	};
	return {
		app,
		Posts,
		storage,
		run,
		create,
		coverOf,
		setImage,
		/** The field as the entity holds it, the optional one. */
		field: Post.blueprint.properties.cover,
		drain,
		later,
		settle,
	};
}

/** A PNG header of 40 by 20: what the memory processor reads. */
export const photo = (width = 40, height = 20) =>
	new File([png(width, height)], "me.png", { type: "image/png" });
