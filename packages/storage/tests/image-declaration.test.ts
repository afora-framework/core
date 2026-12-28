import { describe, expect, test } from "bun:test";
import { blueprintBuilderOf, entityOf, Std } from "@afora/core";
import { ImageFormulas, imagePlugin } from "@afora/storage/images";
import { illustratedApp } from "./image-formula.fixtures";

const blueprintOf = blueprintBuilderOf(Std, imagePlugin);

const declare = (
	shape: "optional" | "required" | "text",
	change: readonly ("title" | "cover")[],
) =>
	entityOf(
		blueprintOf((ctx) => {
			const image = ctx.image({
				variants: { thumb: { width: 10 } },
				formats: ["webp"],
			});
			return {
				title: ctx.text,
				cover:
					shape === "text"
						? ctx.optional.text
						: shape === "required"
							? image
							: ctx.optionalOf(image),
			};
		}),
		{
			name: "Post",
			change: change as ["title"],
			formulas: [ImageFormulas.context.illustrated({ image: "cover" })],
		},
	);

describe("illustrated, declared", () => {
	test("refuses a key that is not optional, or not in change (#678)", () => {
		expect(() => declare("optional", ["cover"])).not.toThrow();
		expect(() => declare("required", ["cover"])).toThrow("must be optional");
		expect(() => declare("optional", ["title"])).toThrow('must be in "change"');
	});

	test("the job is refused outside a delivery (#678)", async () => {
		const blog = illustratedApp();
		const id = await blog.create();
		await blog.setImage(id);
		const image = await blog.coverOf(id);
		await expect(blog.run("makeImageVariants", { id, image })).rejects.toThrow(
			"not found",
		);
		expect(blog.storage.keys()).toHaveLength(1);
	});
});
