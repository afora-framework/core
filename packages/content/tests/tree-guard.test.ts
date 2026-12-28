/** `addPage`, and what keeps a tree whole (#657). */
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";
import { brokenIn, siteOf } from "./tree.fixtures";

const { tree } = ContentFormulas.context;

const statusFrom = async (call: Promise<unknown>) =>
	statusOf((await refusalOf(call)) as Error);

test("addPage puts a page under a parent, a slug taken at the root or not (#657)", async () => {
	const site = siteOf();
	await site.page("intro");
	const docs = await site.page("docs");
	const { item } = await site.run("addPage", {
		slug: "intro",
		title: "In docs",
		parent: docs,
		position: 3,
	});
	expect(item).toMatchObject({
		path: "docs/intro",
		depth: 1,
		parent: docs,
		position: 3,
	});
	const { item: root } = await site.run("addPage", { slug: "a", title: "a" });
	expect(root).toMatchObject({ path: "a", depth: 0 });
	expect(await brokenIn(site)).toEqual([]);
});

test("addPage answers 404 for no parent and 409 for a taken path (#657)", async () => {
	const site = siteOf();
	const docs = await site.page("docs");
	const add = (parent: string) =>
		site.run("addPage", { slug: "a", title: "a", parent });
	expect(await statusFrom(add(Bun.randomUUIDv7()))).toBe(404);
	await add(docs);
	expect(await statusFrom(add(docs))).toBe(409);
	expect((await site.stored()).length).toBe(2);
});

test("a slug with a control character is refused, and a path has a top (#657)", async () => {
	const site = siteOf();
	const root = await site.page("docs");
	for (const slug of ["a\u0000b", "a\nb", "a".repeat(1025)]) {
		expect(
			await refusalOf(site.run("create", { slug, title: "t" })),
		).toBeDefined();
		expect(
			await statusFrom(site.run("addPage", { slug, title: "t", parent: root })),
		).toBeLessThan(500);
		expect(await statusFrom(site.run("move", { id: root, slug }))).toBe(409);
	}
	const long = "a".repeat(600);
	const a = await site.page(long);
	const b = await site.page(`b${long}`);
	const c = await site.page("c");
	await site.run("move", { id: c, parent: b });
	// The page itself, and one under it.
	expect(await statusFrom(site.run("move", { id: b, parent: a }))).toBe(409);
	expect(
		await statusFrom(
			site.run("addPage", { slug: long, title: "t", parent: a }),
		),
	).toBe(409);
	expect(await brokenIn(site)).toEqual([]);
});

/** A tree declared with a part left out, or children open to anyone. */
function declared(without: string[], access?: object) {
	class Page extends entityOf(
		blueprintOf((ctx) => ({ slug: ctx.text })),
		{
			name: "Page",
			versioned: true,
			formulas: [{ use: tree, without: without as never }],
		},
	) {}
	const Pages = repositoryOf({
		entity: Page,
		actions: [
			"findById",
			"findByPath",
			"findMany",
			"findPage",
			"create",
			"update",
			"delete",
		],
	});
	return () => {
		const Site = commandOf({
			name: "Site",
			transaction: true,
			useCases: (ctx) =>
				resourceOf(Pages, { path: "/p", actions: [], access } as never)(ctx),
		});
		applicationOf({
			name: "site",
			commands: { Site },
			repositories: { Pages },
			entities: { Page },
		} as never);
	};
}

function attempt(declare: () => unknown): string {
	try {
		declare();
	} catch (error) {
		return String(
			(error as { details?: { reason?: unknown } }).details?.reason ?? error,
		);
	}
	return "declared";
}

test("what keeps the tree whole is not left out (#657)", () => {
	for (const name of ["removePage", "move", "reorder", "addPage"]) {
		expect([name, attempt(() => declared([name])())]).toEqual([
			name,
			expect.stringContaining("needs"),
		]);
	}
});

test("children and byPath answer the pages as they are edited: not public (#657)", () => {
	for (const name of ["children", "byPath", "move", "addPage"]) {
		expect(declared([], { [name]: { public: true } })).toThrow();
	}
	expect(declared([])).not.toThrow();
});

test("a delete written by hand is told what to serve, in a sentence (#657)", () => {
	class Page extends entityOf(
		blueprintOf((ctx) => ({ slug: ctx.text })),
		{ name: "Page", versioned: true, formulas: [tree] },
	) {}
	const Pages = repositoryOf({
		entity: Page,
		actions: [
			"findById",
			"findByPath",
			"findMany",
			"findPage",
			"create",
			"update",
			"delete",
		],
	});
	let message = "";
	try {
		commandOf({
			name: "Site",
			useCases: (ctx) => ({ drop: ctx.delete(Pages, {}) }),
		});
	} catch (error) {
		message = (error as Error).message;
	}
	expect(message).toContain('removed by "removePage"');
	expect(message).not.toContain("without");
	expect(message).not.toMatch(/[,:]:|\.\s*already has/);
});
