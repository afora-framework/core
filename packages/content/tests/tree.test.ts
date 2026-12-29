import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";
import { siteOf } from "./tree.fixtures";

test("a new page is at the root, its path is its slug and it comes after the others (#657)", async () => {
	const { run, page } = siteOf();
	await page("b");
	await page("a");
	const { items, total } = await run("children");
	expect(total).toBe(2);
	expect(items).toMatchObject([
		{ slug: "b", path: "b", depth: 0 },
		{ slug: "a", path: "a", depth: 0 },
	]);
	expect(items[0].parent).toBeUndefined();
});

test("the place in the tree is never of the input (#657)", async () => {
	const { run, stored } = siteOf();
	for (const extra of [
		{ path: "x/y" },
		{ parent: "0190a000-0000-7000-8000-000000000000" },
		{ position: 1 },
		{ depth: 3 },
	]) {
		const call = run("create", { slug: "a", title: "a", ...extra });
		expect(statusOf(await refusalOf(call))).toBe(400);
	}
	expect(await stored()).toEqual([]);
});

test("a slug with a slash, which would write another path, is refused (#657)", async () => {
	const { run, stored } = siteOf();
	expect(
		statusOf(await refusalOf(run("create", { slug: "a/b", title: "x" }))),
	).toBe(400);
	expect(await stored()).toEqual([]);
});

test("two pages never have one path (#657)", async () => {
	const { page } = siteOf();
	await page("a");
	expect(statusOf(await refusalOf(page("a")))).toBe(409);
});

test("byPath gives the page of a path, or a 404 (#657)", async () => {
	const { run, page } = siteOf();
	const id = await page("a");
	expect((await run("byPath", { path: "a" })).item.id).toBe(id);
	expect(statusOf(await refusalOf(run("byPath", { path: "z" })))).toBe(404);
});

test("a tree is refused on an entity that is not versioned, or whose place can be changed (#657)", () => {
	const declared = (settings: object) => {
		class Leaf extends entityOf(
			blueprintOf((ctx) => ({ slug: ctx.text, title: ctx.text })),
			{
				name: "Leaf",
				formulas: [ContentFormulas.context.tree],
				...settings,
			} as never,
		) {}
		const Leaves = repositoryOf({
			entity: Leaf,
			...("soft" in settings ? { deletion: "soft" as const } : {}),
			actions: [
				"findById",
				"findByPath",
				"findMany",
				"findPage",
				"create",
				"update",
				"delete",
			] as never,
		});
		return () =>
			commandOf({
				name: "Leaves",
				transaction: true,
				useCases: resourceOf(Leaves, { path: "/l", actions: [] } as never),
			});
	};
	expect(declared({ versioned: true, change: ["title"] })).not.toThrow();
	for (const settings of [
		{ change: ["title"] },
		{ versioned: true, change: ["title", "slug"] },
		{ versioned: true, change: ["path"] },
		{ versioned: true, change: ["title"], soft: true },
	]) {
		expect(declared(settings)).toThrow();
	}
});

test("move and reorder are refused in a command without a transaction (#657)", () => {
	class Leaf extends entityOf(
		blueprintOf((ctx) => ({ slug: ctx.text })),
		{ name: "Leaf", versioned: true, formulas: [ContentFormulas.context.tree] },
	) {}
	const Leaves = repositoryOf({
		entity: Leaf,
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
	expect(() =>
		commandOf({
			name: "Leaves",
			useCases: resourceOf(Leaves, { path: "/l", actions: [] } as never),
		}),
	).toThrow("transaction");
});
