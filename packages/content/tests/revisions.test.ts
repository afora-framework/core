import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { blogOf, postOf, refusalOf } from "./content.fixtures";

test("revise changes the entry and stores what it became, numbered from 1 (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	const first = await blog.run("revise", { entryId, title: "Second" }, "ana");
	expect(first.item).toMatchObject({
		entryId,
		number: 1,
		author: "ana",
		live: false,
		values: { title: "Second", body: "Draft" },
	});
	const second = await blog.run("revise", { entryId, body: null });
	expect(second.item).toMatchObject({
		number: 2,
		values: { title: "Second" },
	});
	expect(second.item.values.body).toBeUndefined();
	expect(second.item.author).toBeUndefined();
	expect((await blog.run("get", { id: entryId })).item.title).toBe("Second");
});

test("revise goes through the rules of the entry: a value it refuses stores nothing (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	for (const input of [{ title: "" }, { reference: "no change" }]) {
		expect(
			statusOf(await refusalOf(blog.run("revise", { entryId, ...input }))),
		).toBe(400);
	}
	expect(
		statusOf(
			await refusalOf(blog.run("revise", { entryId, title: "x", version: 9 })),
		),
	).toBe(409);
	expect((await blog.run("revisions", { entryId })).total).toBe(0);
	expect(
		statusOf(
			await refusalOf(
				blog.run("revise", { entryId: "0190a000-0000-7000-8000-000000000000" }),
			),
		),
	).toBe(404);
});

test("revisions are listed by page, the newest first, and one is read by number (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	const other = await postOf(blog, "Other");
	for (const title of ["a", "b", "c"]) {
		await blog.run("revise", { entryId, title });
	}
	await blog.run("revise", { entryId: other, title: "z" });
	const page = await blog.run("revisions", { entryId, limit: 2 });
	expect(page.total).toBe(3);
	expect(page.items.map((item: { number: number }) => item.number)).toEqual([
		3, 2,
	]);
	expect(
		(await blog.run("revision", { entryId, number: 1 })).item.values.title,
	).toBe("a");
	expect(
		statusOf(await refusalOf(blog.run("revision", { entryId, number: 4 }))),
	).toBe(404);
});

test("the events of the entry are raised by the call that revises it (#657)", async () => {
	const blog = blogOf();
	const entryId = await postOf(blog);
	blog.events.length = 0;
	await blog.run("revise", { entryId, title: "Told" });
	expect(blog.events).toEqual(["post.changed"]);
});
