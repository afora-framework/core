import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	commandOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
} from "@afora/core";
import { refusalOf } from "./content.fixtures";
import { siteOf, treeEntities, under } from "./tree.fixtures";

const { Page } = treeEntities;

describe("removing a page", () => {
	test("a page with nothing under it is removed, and gives the page (#657)", async () => {
		const site = siteOf();
		const id = await site.page("alone");
		expect((await site.run("removePage", { id })).item.path).toBe("alone");
		expect(await site.stored()).toEqual([]);
	});

	test("a page with a page under it is a 409, and nothing is removed (#657)", async () => {
		const site = siteOf();
		const parent = await site.page("docs");
		const child = await under(site, "intro", parent);
		const refused = await refusalOf(site.run("removePage", { id: parent }));
		expect(refused).toBeInstanceOf(UseCaseEntityConflict);
		expect((await site.stored()).length).toBe(2);
		await site.run("removePage", { id: child });
		await site.run("removePage", { id: parent });
		expect(await site.stored()).toEqual([]);
	});

	test("a page that is not there is a 404 (#657)", async () => {
		const site = siteOf();
		expect(
			await refusalOf(site.run("removePage", { id: Bun.randomUUIDv7() })),
		).toBeInstanceOf(UseCaseEntityNotFound);
	});
});

/** A repository of pages with `delete`, and no resource yet. */
const pages = () =>
	repositoryOf({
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

/** Why the command of `useCases` was not declared. */
function refusedWith(useCases: (ctx: never) => object): string {
	try {
		const Site = commandOf({
			name: "Site",
			transaction: true,
			useCases: useCases as never,
		});
		applicationOf({
			name: "site",
			commands: { Site },
			entities: treeEntities,
			provider: inMemoryProvider(),
		} as never);
	} catch (error) {
		const { message, details } = error as Error & { details?: unknown };
		return `${message} ${JSON.stringify(details)}`;
	}
	return "declared";
}

test("the standard delete of a tree is refused when declared, naming removePage (#657)", () => {
	const reason = refusedWith((ctx) =>
		resourceOf(pages(), {
			path: "/pages",
			actions: ["create", "delete"],
		} as never)(ctx),
	);
	expect(reason).toContain("removePage");
});

test("a delete of a tree written by hand is refused when declared (#657)", () => {
	const reason = refusedWith((ctx) => ({
		drop: (ctx as { delete(it: unknown): unknown }).delete(pages()),
	}));
	expect(reason).toContain("delete");
	expect(reason).toContain("removePage");
});
