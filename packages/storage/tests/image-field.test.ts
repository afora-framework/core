import { describe, expect, test } from "bun:test";
import { blueprintBuilderOf, blueprintOf, entityOf, Std } from "@afora/core";
import { InvalidStorageDeclaration } from "@afora/storage";
import { type ImageOptions, imageOf, imagePlugin } from "@afora/storage/images";
import { declarationOf } from "../src/images/field";

const variants = { thumb: { width: 200, height: 200, fit: "cover" } } as const;
const options = { variants, formats: ["webp"] } as const;

const ready = {
	key: "images/Post/1/abc/original.jpg",
	type: "image/jpeg",
	width: 40,
	height: 20,
	state: "ready",
	variants: {
		"thumb.webp": {
			key: "images/Post/1/abc/thumb.webp",
			width: 20,
			height: 10,
			bytes: 99,
		},
	},
};

describe("imageOf", () => {
	const Post = blueprintOf((ctx) => ({
		cover: ctx.optionalOf(imageOf(options)),
	}));

	test("is a field that stores data, not bytes (#678)", () => {
		expect(Post.safeParse({ cover: ready }).issues).toBeUndefined();
		expect(Post.safeParse({}).issues).toBeUndefined();
		for (const cover of [
			new File(["x"], "a.png", { type: "image/png" }),
			"images/a.png",
			{ ...ready, state: "done" },
			{ ...ready, width: 0 },
			{ ...ready, width: 1.5 },
			{ ...ready, more: true },
			{ ...ready, key: 3 },
			{ ...ready, variants: { "thumb.webp": { key: "a" } } },
			{ ...ready, variants: undefined },
		]) {
			expect(Post.safeParse({ cover }).issues).toBeDefined();
		}
	});

	test("keeps a row whose variants the declaration no longer names (#678)", () => {
		const old = {
			...ready,
			variants: { "gone.avif": ready.variants["thumb.webp"] },
		};
		expect(Post.safeParse({ cover: old }).issues).toBeUndefined();
	});

	test("takes its defaults: 10 MB, 40 million pixels and fit inside (#678)", () => {
		const declared = declarationOf(
			imageOf({ variants: { page: { width: 1200 } }, formats: ["avif"] }),
		);
		expect(declared).toEqual({
			variants: { page: { width: 1200, fit: "inside" } },
			formats: ["avif"],
			maxBytes: 10_000_000,
			maxPixels: 40_000_000,
		});
		// The optional form of the field says the same.
		const Image = imageOf(options);
		const Optional = blueprintOf((ctx) => ({ a: ctx.optionalOf(Image) }))
			.properties.a;
		expect(declarationOf(Optional)).toBe(declarationOf(Image));
		expect(declarationOf(Std.properties.text)).toBeUndefined();
		expect(declarationOf("text")).toBeUndefined();
	});

	test("comes to a blueprint as ctx.image, through its plugin (#678)", () => {
		const withImages = blueprintBuilderOf(Std, imagePlugin);
		class Post extends entityOf(
			withImages((ctx) => ({
				cover: ctx.optionalOf(ctx.image.with(options)),
				banner: ctx.optionalOf(ctx.image(options)),
			})),
			{ name: "Post" },
		) {}
		expect(declarationOf(Post.blueprint.properties.cover)?.formats).toEqual([
			"webp",
		]);
		// blueprintOf of the core has no such field.
		expect(
			blueprintOf((ctx) => ({ has: "image" in ctx ? ctx.text : ctx.integer }))
				.properties.has,
		).toBe(Std.properties.integer);
	});

	test("takes 1 to 10 variants by 1 to 3 formats, with sides of 1 to 4096 (#678)", () => {
		const many = (count: number) =>
			Object.fromEntries(
				Array.from({ length: count }, (_, i) => [`v${i}`, { width: 1 }]),
			);
		for (const good of [
			{ variants: many(10), formats: ["webp", "avif", "jpeg"] },
			{ variants: { a: { width: 4096, height: 1 } }, formats: ["png"] },
		]) {
			expect(() => imageOf(good as ImageOptions)).not.toThrow();
		}
		for (const bad of [
			undefined,
			{},
			{ formats: ["webp"] },
			{ variants, formats: [] },
			{ variants },
			{ variants: {}, formats: ["webp"] },
			{ variants: many(11), formats: ["webp"] },
			{ variants, formats: ["webp", "avif", "jpeg", "png"] },
			{ variants, formats: ["webp", "webp"] },
			{ variants, formats: ["gif"] },
			{ variants: { a: { width: 0 } }, formats: ["webp"] },
			{ variants: { a: { width: 4097 } }, formats: ["webp"] },
			{ variants: { a: { width: 1.5 } }, formats: ["webp"] },
			{ variants: { a: {} }, formats: ["webp"] },
			{ variants: { a: { width: 1, height: 4097 } }, formats: ["webp"] },
			{ variants: { a: { width: 1, fit: "fill" } }, formats: ["webp"] },
			{ variants: { a: { width: 1, crop: true } }, formats: ["webp"] },
			// The name is part of a key of the storage.
			{ variants: { "../a": { width: 1 } }, formats: ["webp"] },
			{ variants: { "a.b": { width: 1 } }, formats: ["webp"] },
			{ variants: { "": { width: 1 } }, formats: ["webp"] },
			{ ...options, maxBytes: 0 },
			{ ...options, maxPixels: 1.5 },
			{ ...options, maxWidth: 10 },
		]) {
			expect(() => imageOf(bad as unknown as ImageOptions)).toThrow(
				InvalidStorageDeclaration,
			);
		}
	});
});
