/** An image is written by its formula alone: no revision holds it. */
import { expect, test } from "bun:test";
import { type Life, lifeOf, photo } from "./life.fixtures";

const blog = (site: Life, operation: string, input: object = {}) =>
	site.run("Blog", "a", operation, input);
const coverOf = async (site: Life, id: string) =>
	(await blog(site, "get", { id })).item.toJSON().cover;
const publicCover = async (site: Life, entryId: string) =>
	(await blog(site, "published", { entryId })).item.values.cover;

async function pictured() {
	const site = lifeOf();
	const id = (await blog(site, "create", { slug: "a", title: { pt: "A" } }))
		.item.id;
	await blog(site, "setImage", { id, file: photo() });
	await site.settle();
	return { site, id };
}

test("a revision does not store the image, and the published view reads it from the entry (#678)", async () => {
	const { site, id } = await pictured();
	const { item } = await blog(site, "revise", { entryId: id });
	expect(item.values).not.toHaveProperty("cover");
	await blog(site, "publish", { entryId: id });
	const first = await coverOf(site, id);
	expect(await publicCover(site, id)).toEqual(first);
	// Replaced with nothing revised nor published: the page shows the new one.
	await blog(site, "setImage", { id, file: photo(60) });
	await site.settle();
	const second = await publicCover(site, id);
	expect(second).toEqual(await coverOf(site, id));
	expect(second.key).not.toBe(first.key);
	expect(await site.stored(second)).toBe(true);
	await blog(site, "removeImage", { id });
	await site.settle();
	expect(await publicCover(site, id)).toBeUndefined();
});

test("publish and revert leave the image as the entry has it (#678)", async () => {
	const { site, id } = await pictured();
	await blog(site, "revise", { entryId: id });
	await blog(site, "setImage", { id, file: photo(60) });
	await site.settle();
	const now = await coverOf(site, id);
	await blog(site, "revise", { entryId: id, title: { pt: "B" } });
	await blog(site, "revert", { entryId: id, number: 1 });
	await blog(site, "publish", { entryId: id, number: 1 });
	await site.settle();
	expect(await coverOf(site, id)).toEqual(now);
	expect(await publicCover(site, id)).toEqual(now);
	expect(await site.stored(now)).toBe(true);
});

test("an image revised while pending is not left pending in what is published (#678)", async () => {
	const { site, id } = await pictured();
	await blog(site, "setImage", { id, file: photo(60) });
	await blog(site, "revise", { entryId: id });
	await blog(site, "publish", { entryId: id });
	await site.settle();
	expect((await publicCover(site, id)).state).toBe("ready");
});

test("a preview shows the image of the entry (#678)", async () => {
	const { site, id } = await pictured();
	const { token } = await blog(site, "previewLink", { entryId: id });
	const draft = await blog(site, "preview", { entryId: id, token });
	expect(draft.values.cover).toEqual(await coverOf(site, id));
});
