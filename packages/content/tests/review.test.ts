/** What a public answer, a language and a revert hold to (#657). */
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { StdFormulas } from "@afora/core/experimental";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";
import { newsroom } from "./review.fixtures";

/** Values with keys, shapes and languages the story no longer declares. */
const OLD = {
	title: { pt: "Um", en: "One", fr: "Un" },
	removed: "gone",
	teaser: { pt: "gone", en: "gone" },
	summary: "gone",
	seo: { heading: "kept", removed: "gone" },
	block: { kind: "removed", text: "gone" },
	tags: [{ name: "kept", removed: "gone" }],
	author: { name: "gone" },
};
const TODAY = {
	title: { pt: "Um" },
	seo: { heading: "kept" },
	tags: [{ name: "kept" }],
};

test("a stored revision is answered by the declaration of today (#657)", async () => {
	const { run, storedAs } = newsroom();
	const entryId = await storedAs(OLD);
	expect((await run("published", { entryId })).item.values).toEqual(TODAY);
	expect((await run("publishedList")).items[0].values).toEqual(TODAY);
	const all = { ...TODAY, title: { pt: "Um", en: "One" } };
	expect((await run("revision", { entryId, number: 1 })).item.values).toEqual(
		all,
	);
	expect((await run("revisions", { entryId })).items[0].values).toEqual(all);
	expect(
		(await run("publishLanguage", { entryId, lang: "en" })).item.values,
	).toEqual(all);
});

test("publishing an older revision keeps the languages it was published with (#657)", async () => {
	const { run } = newsroom();
	const { item } = await run("create", { title: { pt: "Um", en: "One" } });
	const entryId = item.id;
	await run("revise", { entryId });
	await run("publish", { entryId });
	await run("publishLanguage", { entryId, lang: "en" });
	await run("revise", { entryId, teaser: "b" });
	await run("publish", { entryId });
	await run("unpublishLanguage", { entryId, lang: "en" });
	await run("publish", { entryId, number: 1 });
	expect((await run("published", { entryId })).item.languages).toEqual([
		"pt",
		"en",
	]);
});

test("missing names the optional keys that were never filled (#657)", async () => {
	const { run } = newsroom();
	await run("create", { title: { pt: "Um", en: "One" } });
	expect((await run("missing")).items[0].missing).toEqual({
		summary: ["pt", "en"],
		"notes.line": ["pt", "en"],
	});
});

test("a revert that would leave keys as they are is refused, with their names (#657)", async () => {
	const { run, storedAs } = newsroom();
	const entryId = await storedAs({ title: { pt: "Antes" }, lead: "other" });
	const refused = await refusalOf(run("revert", { entryId, number: 1 }));
	expect(statusOf(refused as Error)).toBe(409);
	expect((refused as Error).message).toContain('"lead"');
	expect((await run("revisions", { entryId })).total).toBe(1);
});

test("describe() names the keys that are not in a revision (#657)", () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{
			name: "Note",
			change: ["title"],
			formulas: [StdFormulas.context.taggable],
		},
	) {}
	class NoteRevision extends entityOf(
		blueprintOf(() => ({ entry: optionalOf(Note) })),
		{ name: "NoteRevision", formulas: [ContentFormulas.context.revisioned] },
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
	const Desk = commandOf({
		name: "Desk",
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
	const { useCases } = applicationOf({
		name: "notes",
		commands: { Desk },
		repositories: { Notes, Revisions },
		entities: { Note, NoteRevision },
	} as never).describe() as unknown as {
		useCases: Record<string, { description: string }>;
	};
	for (const name of ["ReviseNoteRevision", "PublishedNoteRevision"]) {
		expect(useCases[name]?.description).toContain('"tags"');
	}
});
