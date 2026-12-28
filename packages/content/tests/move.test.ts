import { expect, test } from "bun:test";
import { inMemoryProvider, wrapProvider } from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { refusalOf } from "./content.fixtures";
import { brokenIn, paths, type Site, siteOf, under } from "./tree.fixtures";

const NOBODY = "0190a000-0000-7000-8000-000000000000";

/** `a/b/c`, and `z` at the root. */
async function planted(site: Site) {
	const a = await site.page("a");
	const b = await under(site, "b", a);
	const c = await under(site, "c", b);
	const z = await site.page("z");
	return { a, b, c, z };
}

const get = async (site: Site, id: string) =>
	(await site.run("get", { id })).item;

test("move puts a page under another, and every page below it follows (#657)", async () => {
	const site = siteOf();
	const { b, c, z } = await planted(site);
	const { item } = await site.run("move", { id: b, parent: z });
	expect(item).toMatchObject({ parent: z, path: "z/b", depth: 1 });
	expect(await get(site, c)).toMatchObject({ path: "z/b/c", depth: 2 });
	expect(await brokenIn(site)).toEqual([]);
});

test("a parent of null is the root, and one left out stays (#657)", async () => {
	const site = siteOf();
	const { a, b, c } = await planted(site);
	await site.run("move", { id: b, parent: null });
	expect(await paths(site)).toEqual(["a", "b", "b/c", "z"]);
	await site.run("move", { id: c, position: 3 });
	expect(await get(site, c)).toMatchObject({
		parent: b,
		path: "b/c",
		position: 3,
	});
	await site.run("move", { id: b, parent: a });
	expect(await paths(site)).toEqual(["a", "a/b", "a/b/c", "z"]);
});

test("a change of slug goes through move, and reaches the paths below (#657)", async () => {
	const site = siteOf();
	const { a, b } = await planted(site);
	const { item } = await site.run("move", { id: b, slug: "bee" });
	expect(item).toMatchObject({ slug: "bee", path: "a/bee", parent: a });
	expect(await paths(site)).toEqual(["a", "a/bee", "a/bee/c", "z"]);
});

test("move refuses a cycle, a path that is taken, a slug with a slash and a page that is not there (#657)", async () => {
	const site = siteOf();
	const { a, b, c, z } = await planted(site);
	const before = await site.stored();
	for (const [input, status] of [
		[{ id: a, parent: a }, 409],
		[{ id: a, parent: c }, 409],
		[{ id: z, slug: "a" }, 409],
		[{ id: b, slug: "x/y" }, 409],
		[{ id: b, parent: NOBODY }, 404],
		[{ id: NOBODY, parent: a }, 404],
	] as const) {
		expect(statusOf(await refusalOf(site.run("move", input)))).toBe(status);
	}
	expect(await site.stored()).toEqual(before);
});

test("a move that fails half way leaves the tree as it was (#657)", async () => {
	let left = Number.POSITIVE_INFINITY;
	const provider = wrapProvider(inMemoryProvider(), {
		around: ({ operation }, next) => {
			if (operation === "update" && left-- === 0) {
				throw new Error("the database is gone");
			}
			return next();
		},
	});
	const site = siteOf(provider);
	const { b, z } = await planted(site);
	const before = await site.stored();
	left = 1;
	expect(await refusalOf(site.run("move", { id: b, parent: z }))).toBeDefined();
	expect(left).toBeLessThan(0);
	expect(await site.stored()).toEqual(before);
});

test("a move of more than 1000 pages below is refused, and nothing is written (#657)", async () => {
	const site = siteOf();
	const top = await site.page("top");
	const other = await site.page("other");
	for (let index = 0; index < 1001; index++) {
		await site.repositories.Pages.create({
			slug: `p${index}`,
			title: "x",
			parent: top,
			position: index,
			path: `top/p${index}`,
			depth: 1,
		} as never);
	}
	const error = await refusalOf(site.run("move", { id: top, parent: other }));
	expect(statusOf(error)).toBe(409);
	expect(error?.message).toContain("1000");
	expect((await get(site, top)).path).toBe("top");
});

test("reorder takes every sibling, exactly, and gives each its place (#657)", async () => {
	const site = siteOf();
	const a = await site.page("a");
	const [x, y, z] = [
		await under(site, "x", a),
		await under(site, "y", a),
		await under(site, "z", a),
	];
	await site.run("reorder", { parent: a, ids: [z, x, y] });
	const { items } = await site.run("children", { parent: a });
	expect(items.map((item: { slug: string }) => item.slug)).toEqual([
		"z",
		"x",
		"y",
	]);
	// A page that comes later is last.
	await under(site, "w", a);
	expect((await site.run("children", { parent: a })).items.at(-1).slug).toBe(
		"w",
	);
	for (const ids of [[z, x, y], [z, x, x], [z], [z, x, y, a]]) {
		expect(
			statusOf(await refusalOf(site.run("reorder", { parent: a, ids }))),
		).toBe(409);
	}
});

test("reorder at the root takes the pages of the root (#657)", async () => {
	const site = siteOf();
	const [a, b] = [await site.page("a"), await site.page("b")];
	await under(site, "c", a);
	await site.run("reorder", { ids: [b, a] });
	expect(
		(await site.run("children")).items.map(
			(item: { slug: string }) => item.slug,
		),
	).toEqual(["b", "a"]);
});
