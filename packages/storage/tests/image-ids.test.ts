import { describe, expect, test } from "bun:test";
import { illustratedApp, photo } from "./image-formula.fixtures";

const IDS = [
	"a/b",
	"..",
	"%2F",
	".hidden.",
	"con",
	"_YS9i",
	"çã-ü 中文 🎉",
	"x".repeat(256),
];

describe("an image of a row whose id is any text", () => {
	for (const id of IDS) {
		const shown = id.length > 20 ? `${id.length} characters` : id;
		test(`"${shown}": made, replaced and removed (#678)`, async () => {
			const blog = illustratedApp(undefined, undefined, undefined, {
				textIds: true,
			});
			await blog.create(id);
			await blog.setImage(id);
			await blog.settle();
			expect((await blog.coverOf(id))?.state).toBe("ready");
			expect(blog.storage.keys()).toHaveLength(5);
			await blog.setImage(id, photo(30, 30));
			await blog.settle();
			expect(blog.storage.keys()).toHaveLength(5);
			await blog.run("removeImage", { id });
			await blog.settle();
			expect(blog.storage.keys()).toEqual([]);
		});
	}

	test("two ids never share a directory (#678)", async () => {
		const blog = illustratedApp(undefined, undefined, undefined, {
			textIds: true,
		});
		const directories = new Set<string>();
		for (const id of ["a/b", "_YS9i", "a", "a%2Fb"]) {
			await blog.create(id);
			await blog.setImage(id);
			const key = (await blog.coverOf(id))?.key as string;
			directories.add(key.split("/").slice(1, -1).join("/"));
		}
		expect(directories.size).toBe(4);
	});
});
