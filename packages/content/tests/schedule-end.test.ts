/** An end that was scheduled is kept, whatever the order of what happens (#657). */
import { expect, test } from "bun:test";
import { type Blog, blogOf, postOf } from "./content.fixtures";

const HOUR = 3_600_000;
const at = (blog: Blog, hours: number): string =>
	new Date(blog.clock.now() + hours * HOUR).toISOString();

async function written(blog: Blog, ...titles: string[]): Promise<string> {
	const entryId = await postOf(blog);
	await blog.run("revise", { entryId, title: "a" });
	for (const title of titles) await blog.run("revise", { entryId, title });
	return entryId;
}

const live = async (blog: Blog): Promise<number | undefined> =>
	(await blog.run("publishedList")).items[0]?.number;

const later = async (blog: Blog, hours: number) => {
	blog.clock.advance({ hours });
	await blog.jobs();
};

for (const published of [false, true]) {
	for (const from of [undefined, -1, 0, 1]) {
		for (const runs of ["on time", "late", "twice"] as const) {
			test(`${published ? "published now, " : ""}publishAt ${from ?? "left out"}, run ${runs}: nothing is public after the end (#657)`, async () => {
				const blog = blogOf();
				const entryId = await written(blog);
				if (published) await blog.run("publish", { entryId });
				await blog.run("schedule", {
					entryId,
					number: 1,
					...(from === undefined ? {} : { publishAt: at(blog, from) }),
					unpublishAt: at(blog, 2),
				});
				if (runs !== "late") {
					await blog.jobs();
					await later(blog, 1);
					if (runs === "twice") await blog.jobs();
					expect(await live(blog)).toBe(
						published || from !== undefined ? 1 : undefined,
					);
					await later(blog, 1);
				} else {
					await later(blog, 30);
				}
				if (runs === "twice") await blog.jobs();
				expect(await live(blog)).toBeUndefined();
			});
		}
	}
}

test("unpublishAt with no number is of the published revision, drafts ahead or not (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog);
	await blog.run("publish", { entryId });
	await blog.run("revise", { entryId, title: "b" });
	const { item } = await blog.run("schedule", {
		entryId,
		unpublishAt: at(blog, 1),
	});
	expect(item).toMatchObject({ number: 1, live: true });
	await later(blog, 1);
	expect(await live(blog)).toBeUndefined();
});

test("a schedule with no number and no time cancels that of the published one (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog);
	await blog.run("publish", { entryId });
	await blog.run("schedule", { entryId, unpublishAt: at(blog, 1) });
	await blog.run("revise", { entryId, title: "b" });
	await blog.run("schedule", { entryId });
	await later(blog, 2);
	expect(await live(blog)).toBe(1);
});

test("the end goes to the revision that takes its place (#657)", async () => {
	for (const by of ["hand", "schedule"]) {
		const blog = blogOf();
		const entryId = await written(blog);
		await blog.run("publish", { entryId });
		await blog.run("schedule", { entryId, unpublishAt: at(blog, 2) });
		await blog.run("revise", { entryId, title: "b" });
		if (by === "hand") await blog.run("publish", { entryId });
		else {
			await blog.run("schedule", { entryId, publishAt: at(blog, 1) });
			await later(blog, 1);
		}
		expect(await live(blog)).toBe(2);
		await later(blog, 2);
		expect(await live(blog)).toBeUndefined();
	}
});

test("a late publish does not undo a newer revision published by hand since (#657)", async () => {
	for (const waited of [0, 3]) {
		const blog = blogOf();
		const entryId = await written(blog);
		await blog.run("schedule", { entryId, publishAt: at(blog, 1) });
		blog.clock.advance({ hours: waited });
		await blog.run("revise", { entryId, title: "b" });
		await blog.run("publish", { entryId });
		await later(blog, 5);
		expect(await live(blog)).toBe(2);
	}
});

test("a window that passed leaves nothing public, the one before included (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog);
	await blog.run("publish", { entryId });
	await blog.run("revise", { entryId, title: "b" });
	await blog.run("schedule", {
		entryId,
		publishAt: at(blog, 1),
		unpublishAt: at(blog, 2),
	});
	await later(blog, 30);
	expect(await live(blog)).toBeUndefined();
});
