/** The life of a page in one application with all of content, as anyone sees it. */
import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { refusalOf } from "./content.fixtures";
import { lifeOf, photo } from "./life.fixtures";

const SITE = "https://site.example";

test("what an anonymous caller sees from the draft of a page to its removal (#657)", async () => {
	const site = lifeOf();
	const editor = (operation: string, input: object = {}) =>
		site.run("Blog", "a", operation, input, "ana");
	const anyone = (operation: string, input: object = {}) =>
		site.run("Blog", "a", operation, input);
	// biome-ignore lint/suspicious/noExplicitAny: the outputs built by the application
	const outputs = (site.App as any).outputs;
	const listed = async () => {
		const sitemap = await outputs.Sitemap.build().handle();
		const feed = await outputs.News.build().handle();
		expect([sitemap.status, feed.status]).toEqual([200, 200]);
		return {
			sitemap: [...String(sitemap.body).matchAll(/<loc>([^<]*)<\/loc>/g)].map(
				(found) => found[1],
			),
			feed: (JSON.parse(String(feed.body)).items as { title: string }[]).map(
				(item) => item.title,
			),
		};
	};
	const published = async (entryId: string, lang?: string) =>
		(await anyone("published", { entryId, ...(lang && { lang }) })).item;
	const absent = async (entryId: string) => {
		expect(statusOf(await refusalOf(anyone("published", { entryId })))).toBe(
			404,
		);
		expect((await anyone("publishedList")).items).toEqual([]);
		expect(await listed()).toEqual({ sitemap: [], feed: [] });
	};
	const addresses = async (entryId: string) => {
		const { cover } = (await published(entryId)).values;
		const found = await site.urls(cover as never);
		return { cover, url: found?.variants.thumb?.png?.url };
	};

	// Draft.
	const entryId = (
		await editor("create", { slug: "a", title: { pt: "Um", en: "One" } })
	).item.id;
	await editor("revise", { entryId });
	await absent(entryId);

	// Image: nothing is public by it.
	await editor("setImage", { id: entryId, file: photo() });
	await site.settle();
	await absent(entryId);
	const { token } = await editor("previewLink", { entryId });
	const draft = await anyone("preview", { entryId, token });
	expect(await site.stored(draft.values.cover)).toBe(true);

	// Publish, the default language alone, then the other.
	await editor("publish", { entryId });
	expect((await published(entryId, "en")).values.title).toBe("Um");
	await editor("publishLanguage", { entryId, lang: "en" });
	expect((await published(entryId, "en")).values.title).toBe("One");
	const first = await addresses(entryId);
	expect(first.url).toStartWith("https://cdn.example/images/Post/");
	expect(await listed()).toEqual({
		sitemap: [`${SITE}/posts/${entryId}`],
		feed: ["Um"],
	});

	// Edit: what was published stays.
	await editor("revise", { entryId, title: { pt: "Dois" } });
	expect((await published(entryId)).values.title.pt).toBe("Um");
	expect((await listed()).feed).toEqual(["Um"]);

	// Replace the image: the published page shows it at once.
	await editor("setImage", { id: entryId, file: photo(60) });
	await site.settle();
	const second = await addresses(entryId);
	expect(second.url).not.toBe(first.url);
	expect(await site.stored(second.cover as never)).toBe(true);
	expect(await site.stored(first.cover as never)).toBe(false);

	// The edit, at its time.
	await editor("schedule", {
		entryId,
		publishAt: new Date(site.clock.now() + 1000).toISOString(),
	});
	expect((await published(entryId)).values.title.pt).toBe("Um");
	site.clock.advance({ hours: 1 });
	await site.settle();
	expect((await published(entryId)).values.title.pt).toBe("Dois");

	// Revert: the words of the first revision, the image of the entry.
	await editor("revert", { entryId, number: 1 });
	expect((await published(entryId)).values.title.pt).toBe("Dois");
	await editor("publish", { entryId });
	expect((await published(entryId)).values.title.pt).toBe("Um");
	expect((await addresses(entryId)).url).toBe(second.url);

	// Unpublish: the link of a preview still shows the draft.
	await editor("unpublish", { entryId });
	await absent(entryId);
	expect((await anyone("preview", { entryId, token })).values.cover).toEqual(
		second.cover as never,
	);

	// Delete, soft: published once more first, which stays until it is taken off.
	await editor("publish", { entryId });
	await editor("delete", { id: entryId });
	await site.settle();
	expect((await addresses(entryId)).url).toBe(second.url);
	expect((await listed()).feed).toEqual(["Um"]);
	expect(await site.stored(second.cover as never)).toBe(true);
	expect(statusOf(await refusalOf(anyone("preview", { entryId, token })))).toBe(
		404,
	);
	await editor("unpublish", { entryId });
	await absent(entryId);
});

test("a page of the tree takes an image and leaves none behind (#677)", async () => {
	const site = lifeOf();
	const editor = (operation: string, input: object = {}) =>
		site.run("Tree", "a", operation, input, "ana");
	const { id } = (await editor("addPage", { slug: "docs", title: "Docs" }))
		.item;
	await editor("setPageImage", { id, file: photo() });
	await site.settle();
	const { cover } = (await editor("getPage", { id })).item.toJSON();
	expect(cover.state).toBe("ready");
	expect(await site.stored(cover)).toBe(true);
	await editor("removePage", { id });
	await site.settle();
	expect(await site.stored(cover)).toBe(false);
});
