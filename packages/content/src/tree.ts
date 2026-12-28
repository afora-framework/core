import {
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { fields, inputs, metaOf, type RunOptions, type Target } from "./shared";
import { TREE_KEYS } from "./tree-records";

/** A page as the use cases of the tree read it. */
export interface Page {
	readonly id: string;
	readonly slug: string;
	readonly parent?: string | undefined;
	readonly position: number;
	readonly path: string;
	readonly depth: number;
	placeAt(
		parent: string | undefined,
		position: number,
		path: string,
		depth: number,
	): Page;
	reslug(slug: string): Page;
}

export interface Pages {
	findById(id: string): Promise<Page | undefined>;
	findByPath(path: string): Promise<Page | undefined>;
	findMany(query: object): Promise<readonly Page[]>;
	findPage(query: object): Promise<object>;
	update(page: Page): Promise<Page>;
	delete(page: Page): Promise<Page>;
}

export const pagesOf = ({ dependencies }: RunOptions): Pages =>
	dependencies.repository as Pages;

/**
 * Refuses, when the use case is made, an entity whose place in the tree could
 * be written around the use cases that keep it whole.
 */
export function checkTree(target: Target): void {
	const open = ["slug", ...TREE_KEYS].filter((key) =>
		target.changeKeys.includes(key),
	);
	if (open.length > 0) {
		target.unavailable(
			`${open.map((key) => `"${key}"`).join(", ")} must not be in the change of the entity: "move" and "reorder" set the place of a page`,
		);
	}
	if (target.deletion === "soft") {
		target.unavailable(
			'its repository must not have deletion "soft": a deleted page would keep a path that a move no longer updates',
		);
	}
	if (
		!target.fields.some(({ key, identity }) => identity && key === "version")
	) {
		target.unavailable(
			'the entity must be "versioned": without it, an update that read a page before a move would write its old path back',
		);
	}
	if (target.fields.some(({ plugin }) => plugin === "ownable")) {
		target.unavailable(
			`${target.entityName} is "ownable", and the use cases of the tree check no owner: they cannot change it`,
		);
	}
}

/** In the order of the tree: by position, then by creation. */
export const ORDER = [{ key: "position" }, { key: "id" }] as const;

/** The pages under one, or those at the root, in their order. */
export const children = useCasePluginOf("children", {
	description:
		"The pages under a page, or those at the root, in their order, by page.",
	requires: { actions: ["findPage"], plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		const list = async (
			input: { parent?: string; limit?: number; offset?: number },
			run: RunOptions,
		) =>
			pagesOf(run).findPage({
				where:
					input.parent === undefined ? { depth: 0 } : { parent: input.parent },
				orderBy: ORDER,
				limit: input.limit ?? 100,
				offset: input.offset ?? 0,
			});
		return {
			...metaOf(target, options, "Children"),
			blueprint: fields(() => ({
				parent: optionalOf(target.field("id").field),
				limit: optionalOf(inputs.limit),
				offset: optionalOf(inputs.offset),
			})),
			response: fields(() => ({
				items: listOf(target.entity),
				total: inputs.offset,
				limit: inputs.limit,
				offset: inputs.offset,
			})),
			dependencies: { repository: target.repository },
			steps: [
				{ run: "list", fn: list, args: ["$input"], as: "page" },
				{ return: "$page" },
			],
		};
	},
});

/** The page of a path. */
export const byPath = useCasePluginOf("byPath", {
	description: "The page of a path, as `a/b/c`.",
	requires: { actions: ["findByPath"], plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		return {
			...metaOf(target, options, "ByPath"),
			blueprint: fields(() => ({ path: StringProperty })),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "repository.findByPath", args: ["$input.path"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				{ return: { item: "$item" } },
			],
		};
	},
});

/** Removes a page that has none under it. */
export const removePage = useCasePluginOf("removePage", {
	description:
		"Removes a page of a tree: refused while there is a page under it.",
	requires: { actions: ["findById", "findMany", "delete"], plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		const drop = async (page: Page, run: RunOptions) => {
			const pages = pagesOf(run);
			// The page is held: a move under it waits, and then finds it gone.
			const under = await pages.findMany({
				where: { parent: page.id },
				limit: 1,
			});
			if (under.length > 0) {
				throw new UseCaseEntityConflict({
					source: "removePage",
					message: "There are pages under this one: move or remove them first.",
				});
			}
			return pages.delete(page);
		};
		return {
			...metaOf(target, options, "RemovePage"),
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				{
					find: "repository.findById",
					args: ["$input.id"],
					lock: true,
					as: "page",
				},
				{ ensure: "exists", value: "$page", error: UseCaseEntityNotFound },
				{ run: "drop", fn: drop, args: ["$page"], as: "item" },
				{ return: { item: "$item" } },
			],
		};
	},
});
