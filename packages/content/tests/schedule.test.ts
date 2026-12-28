import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { type Blog, blogOf, postOf, refusalOf } from "./content.fixtures";

/** An hour from the start of the clock, and two. */
const at = (blog: Blog, hours: number): string =>
	new Date(blog.clock.now() + hours * 3_600_000).toISOString();

async function written(blog: Blog, ...titles: string[]): Promise<string> {
	const entryId = await postOf(blog);
	for (const title of titles) await blog.run("revise", { entryId, title });
	return entryId;
}

const liveNumber = async (
	blog: Blog,
	entryId: string,
): Promise<number | undefined> =>
	(await blog.run("publishedList")).items.find(
		(item: { entryId: string }) => item.entryId === entryId,
	)?.number;

const later = async (blog: Blog, hours: number) => {
	blog.clock.advance({ hours });
	await blog.jobs();
};

test("a scheduled revision is published and unpublished at its times, by the clock (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	await blog.run("schedule", {
		entryId,
		publishAt: at(blog, 1),
		unpublishAt: at(blog, 3),
	});
	await blog.jobs();
	expect(await liveNumber(blog, entryId)).toBeUndefined();
	await later(blog, 1);
	expect(await liveNumber(blog, entryId)).toBe(1);
	await later(blog, 2);
	expect(await liveNumber(blog, entryId)).toBeUndefined();
});

test("an instant with an offset is kept in UTC, and one without is refused (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	const { item } = await blog.run("schedule", {
		entryId,
		publishAt: "2030-05-01T09:00:00-03:00",
	});
	expect(item.publishAt).toBe("2030-05-01T12:00:00.000Z");
	expect(
		statusOf(
			await refusalOf(
				blog.run("schedule", { entryId, publishAt: "2030-05-01T09:00:00" }),
			),
		),
	).toBe(400);
});

test("an unpublish that is not after the publish is refused, and nothing is kept (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	for (const hours of [1, 2]) {
		const call = blog.run("schedule", {
			entryId,
			publishAt: at(blog, 2),
			unpublishAt: at(blog, hours),
		});
		expect(statusOf(await refusalOf(call))).toBe(409);
	}
	const { item } = await blog.run("revision", { entryId, number: 1 });
	expect(item.publishAt).toBeUndefined();
	await later(blog, 5);
	expect(await liveNumber(blog, entryId)).toBeUndefined();
});

test("a new schedule replaces the one before: the job of the old time does nothing (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	await blog.run("schedule", { entryId, publishAt: at(blog, 1) });
	await blog.run("schedule", { entryId, publishAt: at(blog, 3) });
	await later(blog, 2);
	expect(await liveNumber(blog, entryId)).toBeUndefined();
	await later(blog, 2);
	expect(await liveNumber(blog, entryId)).toBe(1);
});

test("a schedule with no time cancels what was scheduled (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	await blog.run("schedule", { entryId, publishAt: at(blog, 1) });
	await blog.run("schedule", { entryId });
	await later(blog, 2);
	expect(await liveNumber(blog, entryId)).toBeUndefined();
});

test("a schedule is of the revision it named, though a later one was made (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a", "b");
	await blog.run("schedule", { entryId, number: 1, publishAt: at(blog, 1) });
	await blog.run("revise", { entryId, title: "c" });
	await later(blog, 2);
	expect(await liveNumber(blog, entryId)).toBe(1);
});

test("jobs that run late never publish what should already be off (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	await blog.run("schedule", {
		entryId,
		publishAt: at(blog, 1),
		unpublishAt: at(blog, 2),
	});
	await later(blog, 10);
	await blog.jobs();
	expect(await liveNumber(blog, entryId)).toBeUndefined();
});

test("the run of a job is refused when a caller asks for it (#657)", async () => {
	const blog = blogOf();
	const entryId = await written(blog, "a");
	const { item } = await blog.run("schedule", {
		entryId,
		publishAt: at(blog, 1),
	});
	for (const operation of ["scheduledPublish", "scheduledUnpublish"]) {
		const call = blog.run(operation, {
			entryId,
			number: 1,
			at: item.publishAt,
		});
		expect(statusOf(await refusalOf(call))).toBe(404);
	}
	expect(await liveNumber(blog, entryId)).toBeUndefined();
});
