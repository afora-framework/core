import { afterAll, describe, expect, test } from "bun:test";
import { blogOf, postOf } from "./content.fixtures";
import { databases, type TestDatabase } from "./stores.fixtures";

async function opened(database: TestDatabase) {
	const blog = blogOf(await database.make());
	await blog.App.migrate({ mode: "apply" });
	return blog;
}

for (const database of databases) {
	describe(`calls at once on ${database.name}`, () => {
		afterAll(() => database.close());

		test("revisions made at once of one entry are numbered one after the other (#657)", async () => {
			const blog = await opened(database);
			const entryId = await postOf(blog);
			await Promise.all(
				["a", "b", "c", "d", "e", "f"].map((title) =>
					blog.run("revise", { entryId, title }),
				),
			);
			const { items } = await blog.run("revisions", { entryId });
			expect(items.map((item: { number: number }) => item.number)).toEqual([
				6, 5, 4, 3, 2, 1,
			]);
		});
	});
}
