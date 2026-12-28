import { describe, expect, test } from "bun:test";
import { type ImageValue, imageOf, imageUrls } from "@afora/storage/images";
import { memoryStorage } from "@afora/storage/testing";
import { illustratedApp, photo } from "./image-formula.fixtures";

const Cover = imageOf({
	variants: {
		thumb: { width: 10, height: 10, fit: "cover" },
		page: { width: 20 },
	},
	formats: ["webp", "jpeg"],
});

const storage = {
	...memoryStorage(),
	url: async (key: string) => `https://files.test/${key}`,
};
const urlOf = (key: string) => storage.url(key);

const upload: ImageValue = {
	key: "uploads/Post/1/abc",
	type: "image/png",
	width: 40,
	height: 30,
	state: "pending",
	variants: {},
};
const ready: ImageValue = {
	...upload,
	key: "images/Post/1/abc/original.png",
	state: "ready",
	variants: {
		"thumb.webp": {
			key: "images/Post/1/abc/thumb.webp",
			width: 10,
			height: 10,
			bytes: 1,
		},
		"old.png": {
			key: "images/Post/1/abc/old.png",
			width: 1,
			height: 1,
			bytes: 1,
		},
	},
};

/** The sizes the variants will have, for a source of 40 by 30. */
const planned = (url?: string) => {
	const of = (width: number, height: number) => ({
		...(url === undefined ? {} : { url }),
		width,
		height,
	});
	return {
		thumb: { webp: of(10, 10), jpeg: of(10, 10) },
		page: { webp: of(20, 15), jpeg: of(20, 15) },
	};
};

describe("imageUrls", () => {
	test("gives no address of an upload, pending or failed: only the sizes to come (#678)", async () => {
		for (const state of ["pending", "failed"] as const) {
			const urls = await imageUrls(
				{ ...upload, state },
				{ field: Cover, storage },
			);
			expect(urls).toEqual({ variants: planned() });
			expect(JSON.stringify(urls)).not.toContain("uploads/");
		}
	});

	test("with serveOriginal, shows the upload in every place until there is better (#678)", async () => {
		const url = await urlOf(upload.key);
		expect(url).toContain("uploads/");
		expect(
			await imageUrls(upload, { field: Cover, storage, serveOriginal: true }),
		).toEqual({
			original: { url, width: 40, height: 30 },
			variants: planned(url),
		});
	});

	test("gives the rewritten original and each declared variant once ready, and no other (#678)", async () => {
		const original = await urlOf(ready.key);
		const fallback = planned(original);
		expect(await imageUrls(ready, { field: Cover, storage })).toEqual({
			original: { url: original, width: 40, height: 30 },
			variants: {
				thumb: {
					webp: {
						url: await urlOf("images/Post/1/abc/thumb.webp"),
						width: 10,
						height: 10,
					},
					// declared since the image was made
					jpeg: fallback.thumb.jpeg,
				},
				page: fallback.page,
			},
		});
	});

	test("gives sizes alone where the storage has no address, and nothing for no image (#678)", async () => {
		const closed = memoryStorage();
		expect(await imageUrls(ready, { field: Cover, storage: closed })).toEqual({
			original: { width: 40, height: 30 },
			variants: planned(),
		});
		expect(
			await imageUrls(undefined, { field: Cover, storage }),
		).toBeUndefined();
		expect(await imageUrls(null, { field: Cover, storage })).toBeUndefined();
	});

	test("asks the storage for addresses that last as long as said (#678)", async () => {
		const asked: unknown[] = [];
		await imageUrls(ready, {
			field: Cover,
			storage: {
				...storage,
				url: async (key, options) => {
					asked.push(options);
					return key;
				},
			},
			expiresIn: 60,
		});
		expect(asked).toEqual([{ expiresIn: 60 }, { expiresIn: 60 }]);
	});

	test("gives the public address of what is under images/, never of an upload (#678)", async () => {
		const options = {
			field: Cover,
			storage,
			publicUrl: "https://cdn.test/media/",
		};
		const urls = await imageUrls(ready, options);
		expect(urls?.original?.url).toBe(
			"https://cdn.test/media/images/Post/1/abc/original.png",
		);
		expect(urls?.variants.thumb?.webp?.url).toBe(
			"https://cdn.test/media/images/Post/1/abc/thumb.webp",
		);
		const sent = await imageUrls(upload, { ...options, serveOriginal: true });
		expect(sent?.original?.url).toBe(await urlOf(upload.key));
		// a storage with no address of its own, as `localStorage`
		const local = await imageUrls(ready, {
			...options,
			storage: memoryStorage(),
		});
		expect(local?.original?.url).toStartWith("https://cdn.test/media/images/");
	});

	test("the sizes to come are those the job makes (#678)", async () => {
		const blog = illustratedApp();
		const id = await blog.create();
		await blog.setImage(id, photo(33, 21));
		const Field = blog.field;
		const before = await imageUrls(await blog.coverOf(id), {
			field: Field,
			storage,
		});
		await blog.settle();
		const after = await imageUrls(await blog.coverOf(id), {
			field: Field,
			storage: memoryStorage(),
		});
		expect(Object.keys(after?.variants ?? {})).toEqual(["thumb", "page"]);
		expect(after?.variants).toEqual(before?.variants as never);
	});

	test("addresses only what is under images/, in the directory of the value's key (#678)", async () => {
		const elsewhere = [
			"invoices/other/secret.pdf",
			"uploads/Post/1/abc",
			"images/Post/2/abc/thumb.webp",
			"images/Post/1/other/thumb.webp",
			"images/Post/1/abc/deeper/thumb.webp",
			"images/Post/1/abc/../thumb.webp",
		];
		for (const key of elsewhere) {
			const forged: ImageValue = {
				...ready,
				variants: {
					"thumb.webp": { key, width: 10, height: 10, bytes: 1 },
				},
			};
			for (const publicUrl of [undefined, "https://cdn.test"]) {
				const urls = await imageUrls(forged, {
					field: Cover,
					storage,
					...(publicUrl && { publicUrl }),
				});
				expect(urls?.variants.thumb?.webp).toEqual({ width: 10, height: 10 });
			}
		}
	});

	test("gives no address for a value whose key is no image of this module, serveOriginal or not (#678)", async () => {
		for (const key of [
			"invoices/other/secret.pdf",
			"images/secret.pdf",
			"uploads/secret.pdf",
			"uploads/a/b/c/secret.pdf",
		]) {
			const urls = await imageUrls(
				{ ...ready, key },
				{
					field: Cover,
					storage,
					serveOriginal: true,
					publicUrl: "https://cdn.test",
				},
			);
			expect(JSON.stringify(urls)).not.toContain("http");
		}
	});

	test("refuses a field that is no image (#678)", async () => {
		await expect(
			imageUrls(ready, { field: class {} as never, storage }),
		).rejects.toThrow("imageOf");
	});
});
