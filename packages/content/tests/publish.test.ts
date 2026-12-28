import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { type Blog, blogOf, postOf, refusalOf } from "./content.fixtures";

const NOBODY = "0190a000-0000-7000-8000-000000000000";

/** A post with revisions of `titles`, none published. */
async function written(blog: Blog, ...titles: string[]): Promise<string> {
	const entryId = await postOf(blog);
	for (const title of titles) await blog.run("revise", { entryId, title });
	return entryId;
}

const publicAnswer = async (blog: Blog, entryId: string) =>
	JSON.stringify([
		await blog.run("published", { entryId }),
		await blog.run("publishedList"),
	]);

test("an edit leaves the public answer byte for byte until publish (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "Live");
	await blog.run("publish", { entryId });
	const before = await publicAnswer(blog, entryId);

	blog.clock.advance({ hours: 1 });
	await blog.run("update", { id: entryId, title: "Plain update" });
	expect(await publicAnswer(blog, entryId)).toBe(before);
	await blog.run("revise", { entryId, title: "Revised" });
	expect(await publicAnswer(blog, entryId)).toBe(before);
	await blog.run("revert", { entryId, number: 1 });
	expect(await publicAnswer(blog, entryId)).toBe(before);
	await blog.run("revise", { entryId, title: "Next" });
	expect(await publicAnswer(blog, entryId)).toBe(before);

	await blog.run("publish", { entryId });
	expect((await blog.run("published", { entryId })).item.values.title).toBe(
		"Next",
	);
});

test("the public answer is the values, the number and the time: no author, no id of a revision (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	await blog.run("revise", { entryId, title: "Live" }, "ana");
	await blog.run("publish", { entryId });
	const { item } = await blog.run("published", { entryId });
	expect(Object.keys(item).sort()).toEqual([
		"entryId",
		"number",
		"publishedAt",
		"values",
	]);
	expect((await blog.run("publishedList")).items).toEqual([item]);
});

test("publish takes a number, keeps one revision live for each entry and unpublish takes it off (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a", "b");
	expect(
		(await blog.run("publish", { entryId, number: 1 })).item,
	).toMatchObject({ number: 1, live: true });
	await blog.run("publish", { entryId });
	const { items } = await blog.run("revisions", { entryId });
	expect(
		items.map((item: { number: number; live: boolean }) => [
			item.number,
			item.live,
		]),
	).toEqual([
		[2, true],
		[1, false],
	]);
	expect((await blog.run("unpublish", { entryId })).item).toMatchObject({
		number: 2,
		live: false,
	});
	expect((await blog.run("publishedList")).total).toBe(0);
	for (const call of [
		blog.run("published", { entryId }),
		blog.run("unpublish", { entryId }),
		blog.run("publish", { entryId, number: 3 }),
		blog.run("publish", { entryId: NOBODY }),
	]) {
		expect(statusOf(await refusalOf(call))).toBe(404);
	}
});

test("publish of an entry with no revision is a 404 (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	expect(statusOf(await refusalOf(blog.run("publish", { entryId })))).toBe(404);
});

test("publishing again the live revision keeps its time (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	const { item } = await blog.run("publish", { entryId });
	blog.clock.advance({ hours: 1 });
	expect((await blog.run("publish", { entryId })).item.publishedAt).toBe(
		item.publishedAt,
	);
});

test("publishedList pages by the time of publication, the newest first (#657)", async () => {
	const blog = blogOf();
	const ids: string[] = [];
	for (const title of ["a", "b", "c"]) {
		const entryId = await written(blog, title);
		await blog.run("publish", { entryId });
		ids.push(entryId);
		blog.clock.advance({ minutes: 1 });
	}
	const page = await blog.run("publishedList", { limit: 2 });
	expect(page.total).toBe(3);
	expect(page.items.map((item: { entryId: string }) => item.entryId)).toEqual([
		ids[2],
		ids[1],
	]);
});

test("revert gives the entry the values of a revision and stores a new one (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	await blog.run("revise", { entryId, title: "Without a body", body: null });
	await blog.run("revise", { entryId, title: "Later", body: "Added" });
	const { item } = await blog.run("revert", { entryId, number: 1 }, "bia");
	expect(item).toMatchObject({
		number: 3,
		author: "bia",
		live: false,
		values: { title: "Without a body" },
	});
	const post = (await blog.run("get", { id: entryId })).item;
	expect(post.title).toBe("Without a body");
	expect(post.body).toBeUndefined();
	expect(
		statusOf(await refusalOf(blog.run("revert", { entryId, number: 9 }))),
	).toBe(404);
});

test("revert to a revision the entry no longer accepts is a 409 that says why, and writes nothing (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	const post = await blog.repositories.Posts.findById(entryId);
	await blog.repositories.Revisions.create({
		entry: post,
		number: 2,
		numberKey: `${entryId}:2`,
		values: { title: "" },
	} as never);
	const error = await refusalOf(blog.run("revert", { entryId, number: 2 }));
	expect(statusOf(error)).toBe(409);
	expect(error?.message).toContain('revision 2 no longer fits Post: "title"');
	expect((await blog.run("get", { id: entryId })).item.title).toBe("a");
	expect((await blog.run("revisions", { entryId })).total).toBe(2);
});

test("a soft-deleted entry leaves the public answer as it was, and can be unpublished (#657)", async () => {
	const blog = blogOf(undefined, "soft");
	const entryId = await written(blog, "a");
	await blog.run("publish", { entryId });
	const before = await publicAnswer(blog, entryId);
	await blog.run("delete", { id: entryId });
	expect(await publicAnswer(blog, entryId)).toBe(before);
	await blog.run("unpublish", { entryId });
	expect((await blog.run("publishedList")).total).toBe(0);
});
