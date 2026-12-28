import { afterAll, describe, expect, test } from "bun:test";
import {
	blueprintBuilderOf,
	blueprintOf,
	commandOf,
	entityOf,
	optionalOf,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";
import { databases } from "./stores.fixtures";
import { articleOf, type Magazine, magazineOf } from "./translated.fixtures";

async function published(magazine: Magazine, entryId: string, lang?: string) {
	return (
		await magazine.run("published", {
			entryId,
			...(lang === undefined ? {} : { lang }),
		})
	).item;
}

async function live(magazine: Magazine) {
	const id = await articleOf(magazine);
	await magazine.run("publish", { entryId: id });
	return id;
}

for (const database of databases) {
	describe(`languages of the published revision on ${database.name}`, () => {
		afterAll(() => database.close());
		const opened = async () => {
			const magazine = magazineOf(await database.make());
			await magazine.App.migrate({ mode: "apply" });
			return magazine;
		};

		test("a published entry answers the default language alone (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			const item = await published(magazine, id);
			expect(item.languages).toEqual(["pt"]);
			expect(item.values.title).toEqual({ pt: "Título" });
			expect(item.values.seo.blocks).toEqual([{ heading: { pt: "Um" } }]);
			expect(JSON.stringify(item)).not.toMatch(/Title|One|Uno/);
			expect((await published(magazine, id, "en")).values.title).toBe("Título");
		});

		test("a language is published and unpublished by itself (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			await magazine.run("publishLanguage", { entryId: id, lang: "en" });
			const item = await published(magazine, id);
			expect(item.languages).toEqual(["pt", "en"]);
			expect(item.values.title).toEqual({ pt: "Título", en: "Title" });
			expect(JSON.stringify(item)).not.toContain("Uno");
			expect((await published(magazine, id, "en-US")).values.title).toBe(
				"Title",
			);
			await magazine.run("unpublishLanguage", { entryId: id, lang: "en" });
			expect(JSON.stringify(await published(magazine, id))).not.toContain(
				"Title",
			);
		});

		test("a language falls back by its chain among the published ones (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			// es is not published: its value is not read, and en neither.
			expect(
				(await published(magazine, id, "es")).values.seo.blocks[0].heading,
			).toBe("Um");
			await magazine.run("publishLanguage", { entryId: id, lang: "en" });
			const item = await published(magazine, id, "es");
			expect(item.values.seo.blocks[0].heading).toBe("One");
			// en has no summary: the default.
			expect(item.values.summary).toBe("Resumo");
		});

		test("a new revision keeps the languages, and changes nothing until published (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			await magazine.run("publishLanguage", { entryId: id, lang: "en" });
			const before = JSON.stringify(await published(magazine, id));
			await magazine.run("revise", {
				entryId: id,
				title: { pt: "Outro", en: "Other" },
			});
			expect(JSON.stringify(await published(magazine, id))).toBe(before);
			await magazine.run("publish", { entryId: id });
			expect((await published(magazine, id, "en")).values.title).toBe("Other");
		});

		test("a language published while a draft waits stays when the draft is published (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			await magazine.run("revise", { entryId: id, title: { pt: "Outro" } });
			await magazine.run("publishLanguage", { entryId: id, lang: "en" });
			expect((await published(magazine, id, "en")).values.title).toBe("Title");
			await magazine.run("publish", { entryId: id });
			expect((await published(magazine, id)).languages).toEqual(["pt", "en"]);
		});

		test("the default language goes with the entry, and an undeclared one is refused (#657)", async () => {
			const magazine = await opened();
			const id = await live(magazine);
			expect(
				statusOf(
					await refusalOf(
						magazine.run("unpublishLanguage", { entryId: id, lang: "pt" }),
					),
				),
			).toBe(409);
			expect(
				statusOf(
					await refusalOf(
						magazine.run("publishLanguage", { entryId: id, lang: "fr" }),
					),
				),
			).toBe(400);
			expect((await published(magazine, id, "fr")).values.title).toBe("Título");
		});

		test("the published list is filtered as one entry is (#657)", async () => {
			const magazine = await opened();
			await live(magazine);
			const all = await magazine.run("publishedList", {});
			expect(JSON.stringify(all)).not.toContain("Title");
			const read = await magazine.run("publishedList", { lang: "en" });
			expect(read.items[0].values.title).toBe("Título");
		});

		test("missing lists, by key, the languages each entry has no value in (#657)", async () => {
			const magazine = await opened();
			const first = await articleOf(magazine, "one");
			const second = await articleOf(magazine, "two");
			const page = await magazine.run("missing", { limit: 1 });
			expect(page).toMatchObject({ total: 2, limit: 1, offset: 0 });
			const rest = await magazine.run("missing", { limit: 1, offset: 1 });
			const items = [...page.items, ...rest.items];
			expect(items.map(({ entryId }) => entryId).sort()).toEqual(
				[first, second].sort(),
			);
			expect(items[0].missing).toEqual({
				title: ["es"],
				summary: ["en", "es"],
			});
		});
	});
}

/** Why an entity of these fields takes no `translated`. */
function reasonOf(fields: (ctx: never) => object): string {
	const builder = blueprintBuilderOf(
		Std,
		localizedPluginOf({ default: "pt", others: ["en"] }),
	);
	class Note extends entityOf(builder(fields as never), {
		name: "Note",
		versioned: true,
		change: Object.keys(builder(fields as never).properties) as never,
	}) {}
	class NoteRevision extends entityOf(
		blueprintOf(() => ({ entry: optionalOf(Note) })),
		{
			name: "NoteRevision",
			formulas: [
				ContentFormulas.context.revisioned,
				ContentFormulas.context.translated,
			],
		},
	) {}
	const Notes = repositoryOf({
		entity: Note,
		actions: ["findById", "findPage", "update"],
	});
	const Revisions = repositoryOf({
		entity: NoteRevision,
		relations: [Notes],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	try {
		commandOf({
			name: "Notes",
			transaction: true,
			useCases: (ctx) =>
				resourceOf(Revisions, {
					path: "/n",
					actions: [],
					access: {
						published: { public: true },
						publishedList: { public: true },
					},
				} as never)(ctx),
		});
	} catch (error) {
		return String(
			(error as { details?: { reason?: unknown } }).details?.reason ?? error,
		);
	}
	return "declared";
}

test("an entry with no localized key, or with two default languages, is refused (#657)", () => {
	expect(
		reasonOf(((ctx: { text: unknown }) => ({ title: ctx.text })) as never),
	).toContain("localized");
	const other = blueprintBuilderOf(
		Std,
		localizedPluginOf({ default: "en", others: ["pt"] }),
	);
	const nested = other((ctx) => ({ name: ctx.localizedOf(ctx.text) }));
	expect(
		reasonOf(((ctx: { text: never; localizedOf(of: never): unknown }) => ({
			title: ctx.localizedOf(ctx.text),
			author: nested,
		})) as never),
	).toContain("default");
});
