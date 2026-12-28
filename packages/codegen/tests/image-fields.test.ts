/**
 * The images of `@afora/storage/images` and an `afora.json` (#678): not said in
 * one yet, and refused with a message that says so.
 */
import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { imageOf } from "../../storage/src/images/field";
import { ImageFormulas } from "../../storage/src/images/formula";
import { memoryImageProcessor } from "../../storage/src/images/memory";
import { memoryStorage } from "../../storage/src/memory";
import { extractSpec, validateSpec } from "../src";

const messagesOf = (spec: object) =>
	validateSpec(spec as never).map(({ code, message }) => ({ code, message }));

const spec = (cover: unknown, formulas?: unknown) => ({
	version: 1,
	name: "blog",
	entities: {
		Post: { fields: { cover }, ...(formulas ? { formulas } : {}) },
	},
});

describe("images and afora.json", () => {
	test("refuses an image field, saying where it is declared (#678)", () => {
		expect(
			messagesOf(spec({ image: { variants: {}, formats: ["webp"] } })),
		).toContainEqual({
			code: "invalid_field",
			message: expect.stringContaining("imageOf"),
		});
	});

	test("refuses the formula illustrated, saying it is declared in TypeScript (#678)", () => {
		expect(
			messagesOf(spec("text?", [{ use: "illustrated", image: "cover" }])),
		).toContainEqual({
			code: "unknown_formula",
			message: expect.stringContaining("declared in TypeScript"),
		});
	});

	test("an application with it is described, and is not extracted as something else (#678)", () => {
		class Post extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				cover: ctx.optionalOf(
					imageOf({ variants: { thumb: { width: 10 } }, formats: ["webp"] }),
				),
			})),
			{
				name: "Post",
				change: ["title", "cover"],
				formulas: [ImageFormulas.context.illustrated({ image: "cover" })],
			},
		) {}
		const Posts = repositoryOf({
			entity: Post,
			actions: ["findById", "patch"],
		});
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, {
				path: "/posts",
				actions: [],
				access: { setImage: { public: true }, removeImage: { public: true } },
			}),
			transaction: true,
		});
		const Deliveries = deliveriesOf();
		const app = applicationOf({
			name: "blog",
			provider: inMemoryProvider(),
			entities: { Post, Delivery },
			repositories: { Posts, Deliveries },
			commands: { Blog },
			delivery: { repository: Deliveries },
			services: {
				storage: () => memoryStorage(),
				imageProcessor: () => memoryImageProcessor(),
			},
		});
		const description = app.describe();
		expect(description.entities.Post?.formulas).toMatchObject([
			{ name: "illustrated", options: { image: "cover" } },
		]);
		expect(Object.keys(description.useCases).sort()).toEqual([
			"DiscardImagePost",
			"MakeImageVariantsPost",
			"RemoveImagePost",
			"SetImagePost",
		]);
		expect(() => extractSpec(app)).toThrow('the formula "illustrated"');
	});
});
