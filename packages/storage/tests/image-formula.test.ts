import { describe, expect, test } from "bun:test";
import { memoryLogProvider } from "@afora/core";
import type { ImageProcessor } from "@afora/storage/images";
import { memoryImageProcessor, memoryStorage } from "@afora/storage/testing";
import { bytesOf, gif, gifFrame } from "./fixtures/images";
import { illustratedApp, photo, world } from "./image-formula.fixtures";

const under = (keys: readonly string[], prefix: string) =>
	keys.filter((key) => key.startsWith(prefix));

/** The `<entity>/<id>/<random>` of a key of an upload. */
const directoryOf = (key: string) => key.replace(/^uploads\//, "");

/** A processor that runs `between` once, before its first result. */
function interrupted(between: () => Promise<unknown>): ImageProcessor {
	const memory = memoryImageProcessor();
	let done = false;
	return {
		async process(bytes, options) {
			if (!done) {
				done = true;
				await between();
			}
			return memory.process(bytes, options);
		},
	};
}

describe("setImage", () => {
	test("stores the upload under uploads/ alone, pending, with the size as it is shown (#678)", async () => {
		const blog = illustratedApp();
		const id = await blog.create();
		const { item } = await blog.setImage(id);
		const cover = await blog.coverOf(id);
		expect(item.toJSON().cover).toEqual(cover);
		expect(cover).toMatchObject({
			type: "image/png",
			width: 40,
			height: 20,
			state: "pending",
			variants: {},
		});
		expect(cover?.key).toMatch(new RegExp(`^uploads/Post/${id}/[0-9a-f]{32}$`));
		expect(blog.storage.keys()).toEqual([cover?.key as string]);
	});

	test("refuses what is no image, a GIF, and too many bytes or pixels, before anything is stored or decoded: 422 (#678)", async () => {
		let decoded = 0;
		const blog = illustratedApp({
			process: (...args) => {
				decoded++;
				return memoryImageProcessor().process(...args);
			},
		});
		const id = await blog.create();
		for (const [file, reason] of [
			[new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }), "PNG"],
			[new File(["<?php"], "a.png", { type: "image/png" }), "PNG"],
			[new File([gif(2, 2, gifFrame(2, 2))], "a.gif"), "JPEG, PNG, WebP"],
			[new File([bytesOf([0])], "empty.png"), "PNG"],
			[
				new File([await photo().arrayBuffer(), new Uint8Array(4000)], "a"),
				"bytes",
			],
			[photo(101, 100), "pixels"],
		] as const) {
			const error = await blog.setImage(id, file).catch((e: unknown) => e);
			expect((error as { name: string }).name).toBe("InvalidImage");
			expect((error as Error).message).toContain(reason);
		}
		await blog.drain();
		expect(blog.storage.keys()).toEqual([]);
		expect(await blog.coverOf(id)).toBeUndefined();
		expect(decoded).toBe(0);
	});

	test("an id that holds no entity stores nothing (#678)", async () => {
		const blog = illustratedApp();
		const error = await blog
			.setImage("01900000-0000-7000-8000-000000000000")
			.catch((e: unknown) => e);
		expect((error as { name: string }).name).toBe("UseCaseEntityNotFound");
		expect(blog.storage.keys()).toEqual([]);
	});

	test("the field is written by the formula alone: create and update refuse it as any undeclared key (#678)", async () => {
		const blog = illustratedApp();
		const id = await blog.create();
		await blog.setImage(id);
		const cover = await blog.coverOf(id);
		for (const [operation, input] of [
			["create", { title: "x", cover }],
			["update", { id, title: "x", cover }],
		] as const) {
			const error = await blog.run(operation, input).catch((e: unknown) => e);
			expect((error as { name: string }).name).toBe("InvalidUseCaseInput");
		}
		await blog.run("update", { id, title: "Other" });
		expect(await blog.coverOf(id)).toEqual(cover);
	});
});

describe("the job of the variants", () => {
	test("rewrites the original, makes every variant in every format and marks them ready (#678)", async () => {
		const blog = illustratedApp();
		const id = await blog.create();
		await blog.setImage(id);
		const pending = await blog.coverOf(id);
		const directory = directoryOf(pending?.key as string);
		await blog.drain();
		await blog.drain();
		const cover = await blog.coverOf(id);
		expect(cover).toMatchObject({
			key: `images/${directory}/original.png`,
			state: "ready",
			width: 40,
			height: 20,
		});
		expect(Object.keys(cover?.variants ?? {}).sort()).toEqual([
			"page.jpeg",
			"page.webp",
			"thumb.jpeg",
			"thumb.webp",
		]);
		expect(cover?.variants["thumb.webp"]).toMatchObject({
			key: `images/${directory}/thumb.webp`,
			width: 10,
			height: 10,
		});
		// The raw upload is gone, and nothing else is left.
		expect(blog.storage.keys()).toEqual(
			[
				cover?.key,
				...Object.values(cover?.variants ?? {}).map((each) => each.key),
			].sort() as string[],
		);
	});

	test("a job that runs twice at once keeps the objects of the run that marked ready (#678)", async () => {
		const storage = memoryStorage();
		const shared = world();
		const other = illustratedApp(undefined, storage, shared);
		let ran = false;
		// The lease of the first run ends while it works, and another process
		// takes the delivery and finishes before it.
		const blog = illustratedApp(
			interrupted(async () => {
				shared.clock.advance(2 * 60 * 60 * 1000);
				ran = (await other.drain()).done > 0;
				await other.settle();
			}),
			storage,
			shared,
		);
		const id = await blog.create();
		await blog.setImage(id);
		await blog.drain();
		await blog.settle();
		expect(ran).toBe(true);
		const cover = await blog.coverOf(id);
		expect(cover?.state).toBe("ready");
		expect(storage.keys()).toEqual(
			[
				cover?.key,
				...Object.values(cover?.variants ?? {}).map((each) => each.key),
			].sort() as string[],
		);
	});

	test("an image replaced while its job runs keeps nothing of the old job (#678)", async () => {
		let replace: () => Promise<unknown> = async () => {};
		const blog = illustratedApp(interrupted(() => replace()));
		const id = await blog.create();
		await blog.setImage(id);
		const old = await blog.coverOf(id);
		replace = () => blog.setImage(id);
		await blog.drain();
		const directory = directoryOf(old?.key as string);
		expect(under(blog.storage.keys(), `images/${directory}/`)).toEqual([]);
		await blog.settle();
		const next = await blog.coverOf(id);
		expect(next?.state).toBe("ready");
		expect(next?.key).not.toContain(directory);
		expect(
			blog.storage.keys().filter((key) => key.includes(directory)),
		).toEqual([]);
	});

	test("a process killed half way is done again by another (#678)", async () => {
		const storage = memoryStorage();
		const memory = memoryImageProcessor();
		const shared = world();
		let calls = 0;
		const blog = illustratedApp(
			{
				// The original and one variant are written, and then nothing.
				process: (...args) =>
					++calls > 2 ? new Promise<never>(() => {}) : memory.process(...args),
			},
			storage,
			shared,
		);
		const id = await blog.create();
		await blog.setImage(id);
		void blog.drain();
		while (storage.keys().length < 3) await Bun.sleep(1);
		expect((await blog.coverOf(id))?.state).toBe("pending");
		const next = illustratedApp(undefined, storage, shared);
		next.later();
		await next.settle();
		const cover = await next.coverOf(id);
		expect(cover?.state).toBe("ready");
		expect(Object.keys(cover?.variants ?? {})).toHaveLength(4);
		expect(storage.keys()).toHaveLength(5);
	});

	test("a run that finds its image replaced removes what a killed one left (#678)", async () => {
		const storage = memoryStorage();
		const blog = illustratedApp(undefined, storage);
		const id = await blog.create();
		await blog.setImage(id);
		const old = await blog.coverOf(id);
		const directory = directoryOf(old?.key as string);
		await blog.setImage(id);
		// Written by an attempt that died after its image was replaced.
		await storage.put(`images/${directory}/thumb.webp`, new Blob(["x"]));
		await blog.settle();
		expect(storage.keys().filter((key) => key.includes(directory))).toEqual([]);
		expect((await blog.coverOf(id))?.state).toBe("ready");
	});

	test("only the clean original is asked for as an original (#678)", async () => {
		const memory = memoryImageProcessor();
		const asked: (boolean | undefined)[] = [];
		const blog = illustratedApp({
			process: (bytes, options) => {
				asked.push(options.original);
				return memory.process(bytes, options);
			},
		});
		const id = await blog.create();
		await blog.setImage(id);
		await blog.settle();
		expect(asked).toEqual([true, undefined, undefined, undefined, undefined]);
	});

	test("why an image failed is logged, without the file (#678)", async () => {
		const log = memoryLogProvider();
		const blog = illustratedApp(
			{ process: () => Promise.reject(new TypeError("no codec")) },
			memoryStorage(),
			undefined,
			{ log },
		);
		const id = await blog.create();
		await blog.setImage(id);
		for (let attempt = 1; attempt <= 10; attempt++) {
			await blog.drain();
			blog.later();
		}
		expect((await blog.coverOf(id))?.state).toBe("failed");
		const line = log.entries.find((entry) => entry.event === "images.failed");
		expect(line).toMatchObject({
			level: "error",
			fields: { entity: "Post", id, error: "TypeError", reason: "no codec" },
		});
		expect(Object.keys(line?.fields ?? {})).toEqual([
			"entity",
			"id",
			"error",
			"reason",
		]);
	});

	test("a processor that cannot run is told by setImage, which stores nothing (#678)", async () => {
		const storage = memoryStorage();
		const blog = illustratedApp(
			{
				...memoryImageProcessor(),
				ready: () => Promise.reject(new Error("no sharp")),
			},
			storage,
		);
		const id = await blog.create();
		await expect(blog.setImage(id)).rejects.toThrow("no sharp");
		expect(storage.keys()).toEqual([]);
	});

	test("a job that fails for good marks the image failed, keeps the upload and nothing else (#678)", async () => {
		const storage = memoryStorage();
		const memory = memoryImageProcessor();
		let calls = 0;
		const blog = illustratedApp(
			{
				// the original and one variant are written before each failure
				process: (...args) =>
					++calls % 3 === 0
						? Promise.reject(new Error("no"))
						: memory.process(...args),
			},
			storage,
		);
		const id = await blog.create();
		await blog.setImage(id);
		const pending = await blog.coverOf(id);
		for (let attempt = 1; attempt < 10; attempt++) {
			await blog.drain();
			expect(await blog.coverOf(id)).toEqual(pending);
			blog.later();
		}
		await blog.drain();
		expect(await blog.coverOf(id)).toEqual({
			...pending,
			state: "failed",
		} as never);
		expect(storage.keys()).toEqual([pending?.key as string]);
		blog.later();
		expect((await blog.drain()).done).toBe(0);
	});
});
