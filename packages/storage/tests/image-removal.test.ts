import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { ImageFormulas, imagePlugin } from "@afora/storage/images";
import { memoryImageProcessor, memoryStorage } from "@afora/storage/testing";
import { illustratedApp, photo, world } from "./image-formula.fixtures";

/** An entity with an image that has its variants made. */
async function illustrated(rows?: Parameters<typeof illustratedApp>[3]) {
	const storage = memoryStorage();
	const shared = world();
	const blog = illustratedApp(undefined, storage, shared, rows);
	const id = await blog.create();
	await blog.setImage(id);
	await blog.settle();
	expect((await blog.coverOf(id))?.state).toBe("ready");
	expect(storage.keys()).toHaveLength(5);
	return { blog, storage, id, clock: shared.clock };
}

describe("the objects of an image", () => {
	test("replaced: none of the old is left (#678)", async () => {
		const { blog, storage, id } = await illustrated();
		const old = storage.keys();
		await blog.setImage(id, photo(30, 30));
		await blog.settle();
		expect(storage.keys()).toHaveLength(5);
		expect(storage.keys().filter((key) => old.includes(key))).toEqual([]);
	});

	test("removed by removeImage: none is left and the key has no value (#678)", async () => {
		const { blog, storage, id } = await illustrated();
		const { item } = await blog.run("removeImage", { id });
		expect(item.toJSON().cover).toBeUndefined();
		await blog.settle();
		expect(storage.keys()).toEqual([]);
		expect(await blog.coverOf(id)).toBeUndefined();
		// again, with nothing to remove
		await blog.run("removeImage", { id });
		await expect(
			blog.run("removeImage", { id: "01900000-0000-7000-8000-000000000000" }),
		).rejects.toThrow("not found");
	});

	test("a removal that fails is done again (#678)", async () => {
		const storage = memoryStorage();
		let down = false;
		const flaky = {
			...storage,
			delete: (key: string) =>
				down ? Promise.reject(new Error("down")) : storage.delete(key),
		};
		const blog = illustratedApp(undefined, flaky);
		const id = await blog.create();
		await blog.setImage(id);
		await blog.settle();
		down = true;
		await blog.run("removeImage", { id });
		expect((await blog.drain()).failed).toBe(1);
		expect(storage.keys()).toHaveLength(5);
		down = false;
		blog.later();
		await blog.settle();
		expect(storage.keys()).toEqual([]);
	});

	test("removed while its job is to run: none is left (#678)", async () => {
		const storage = memoryStorage();
		const blog = illustratedApp(undefined, storage);
		const id = await blog.create();
		await blog.setImage(id);
		await blog.run("removeImage", { id });
		await blog.settle();
		expect(storage.keys()).toEqual([]);
	});

	test("of a deleted row: none is left (#678)", async () => {
		const { blog, storage, id } = await illustrated();
		const bare = await blog.create();
		await blog.run("delete", { id: bare });
		await blog.run("delete", { id });
		await blog.settle();
		expect(storage.keys()).toEqual([]);
		expect((await blog.drain()).done).toBe(0);
	});

	test("of a soft deleted row: kept, as it may be restored, the upload apart (#678)", async () => {
		const { blog, storage, id } = await illustrated({ deletion: "soft" });
		const made = storage.keys();
		await blog.run("delete", { id });
		await blog.settle();
		expect(storage.keys()).toEqual(made);
	});

	test("of a row soft deleted before its job ran: the job waits for it to be restored (#678)", async () => {
		const storage = memoryStorage();
		const blog = illustratedApp(undefined, storage, world(), {
			deletion: "soft",
		});
		const id = await blog.create();
		await blog.setImage(id);
		const kept = storage.keys();
		await blog.run("delete", { id });
		expect((await blog.drain()).failed).toBe(1);
		expect(storage.keys()).toEqual(kept);
		await blog.app.repositories.Posts.restore(id);
		blog.later();
		await blog.settle();
		expect((await blog.coverOf(id))?.state).toBe("ready");
		expect(storage.keys()).toHaveLength(5);
	});

	test("of a row soft deleted while its job ran, then restored: ready (#678)", async () => {
		const storage = memoryStorage();
		const inner = memoryImageProcessor();
		let during: (() => Promise<unknown>) | undefined;
		const blog = illustratedApp(
			{
				process: async (bytes, options) => {
					const work = during;
					during = undefined;
					await work?.();
					return inner.process(bytes, options);
				},
			},
			storage,
			world(),
			{ deletion: "soft" },
		);
		const id = await blog.create();
		await blog.setImage(id);
		during = () => blog.run("delete", { id });
		// Past the last attempt: it is never marked done while it is pending.
		for (let attempt = 1; attempt <= 9; attempt++) {
			await blog.drain();
			blog.later();
		}
		await blog.app.repositories.Posts.restore(id);
		await blog.settle();
		expect((await blog.coverOf(id))?.state).toBe("ready");
		expect(storage.keys()).toHaveLength(5);
	});

	test("of a row never restored: the delivery fails, and is not done (#678)", async () => {
		const storage = memoryStorage();
		const blog = illustratedApp(undefined, storage, world(), {
			deletion: "soft",
		});
		const id = await blog.create();
		await blog.setImage(id);
		await blog.run("delete", { id });
		let failed = 0;
		for (let attempt = 1; attempt <= 11; attempt++) {
			const drained = await blog.drain();
			failed += drained.failed + (drained.dead ?? 0);
			blog.later();
		}
		expect(failed).toBe(10);
		expect(storage.keys()).toHaveLength(1);
	});

	// The core raises nothing when a row expires: see limits.md.
	test("of an expired row: kept (#678)", async () => {
		const { blog, storage, id, clock } = await illustrated({
			expires: { after: { days: 1 } },
		});
		const made = storage.keys();
		clock.advance(2 * 24 * 60 * 60 * 1000);
		await blog.settle();
		expect(await blog.coverOf(id)).toBeUndefined();
		expect(storage.keys()).toEqual(made);
	});

	test("of the children a delete cascades to: none is left (#678)", async () => {
		const blueprintOf = blueprintBuilderOf(Std, imagePlugin);
		class Album extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Album" },
		) {}
		class Photo extends entityOf(
			blueprintOf((ctx) => ({
				albumId: ctx.id,
				picture: ctx.optionalOf(
					ctx.image({
						variants: { thumb: { width: 10 } },
						formats: ["webp"],
					}),
				),
			})),
			{
				name: "Photo",
				change: ["picture"],
				formulas: [ImageFormulas.context.illustrated({ image: "picture" })],
			},
		) {}
		const Albums = repositoryOf({
			entity: Album,
			actions: ["findById", "create", "delete"],
		});
		const Photos = repositoryOf({
			entity: Photo,
			actions: ["findById", "patch", "create", "delete", "findMany"],
			parents: { albumId: { repository: Albums, onDelete: "cascade" } },
		});
		const access = { public: true } as const;
		const Gallery = commandOf({
			name: "Gallery",
			useCases: (ctx) => ({
				...resourceOf(Albums, {
					path: "/albums",
					actions: ["delete"],
					access,
				})(ctx),
				...resourceOf(Photos, {
					path: "/photos",
					actions: ["create"],
					access,
				})(ctx),
			}),
			transaction: true,
		});
		const Deliveries = deliveriesOf();
		const storage = memoryStorage();
		const app = applicationOf({
			name: "gallery",
			entities: { Album, Photo, Delivery },
			repositories: { Albums, Photos, Deliveries },
			commands: { Gallery },
			provider: inMemoryProvider(),
			delivery: { repository: Deliveries },
			services: {
				storage: () => storage,
				imageProcessor: () => memoryImageProcessor(),
			},
		});
		// biome-ignore lint/suspicious/noExplicitAny: as in the fixtures
		const run = (operation: string, input: object): Promise<any> =>
			// biome-ignore lint/suspicious/noExplicitAny: as above
			(app.commands.Gallery.run as any)(operation, input);
		const albumId = (await app.repositories.Albums.create({ title: "a" })).id;
		const { item } = await run("create", { albumId });
		await run("setImage", { id: item.id, file: photo() });
		for (let pass = 0; pass < 3; pass++) await app.deliveries.drain();
		expect(storage.keys()).toHaveLength(2);
		await run("delete", { id: albumId });
		for (let pass = 0; pass < 3; pass++) await app.deliveries.drain();
		expect(await app.repositories.Photos.findById(item.id)).toBeUndefined();
		expect(storage.keys()).toEqual([]);
	});
});
