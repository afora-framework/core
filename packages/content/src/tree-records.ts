import { blueprintOf, recordOf, recordPluginOf } from "@afora/core";

/** The keys `tree` adds, which only the entity and its use cases write. */
export const TREE_KEYS = ["parent", "position", "path", "depth"] as const;

/** After every position `reorder` gives: where a page that says none goes. */
export const LAST = 2_147_483_647;

/** The longest path, in characters. */
const LONGEST = 1024;
/** And in bytes: what the unique index of every database holds. */
const HEAVIEST = 2048;

export const PATH_LIMIT = `A path is at most ${LONGEST} characters (${HEAVIEST} bytes of UTF-8).`;

export const fitsPath = (path: string): boolean =>
	path.length <= LONGEST && new TextEncoder().encode(path).length <= HEAVIEST;

/** Part of a path: not empty, with no "/" and no control character. */
export const isSlug = (slug: unknown): slug is string =>
	typeof slug === "string" &&
	slug !== "" &&
	!slug.includes("/") &&
	!/\p{Cc}/u.test(slug) &&
	fitsPath(slug);

export const SLUG_RULE = `A slug of a tree is not empty, has no "/" and no control character. ${PATH_LIMIT}`;

/** The path of a page that has no parent: its slug. */
function rootPath(value: unknown): string {
	const { slug } = value as { readonly slug?: unknown };
	if (!isSlug(slug)) {
		throw new TypeError(SLUG_RULE);
	}
	return slug;
}

/** What `tree` adds: where a page is. A new one is last at the root. */
export class TreeRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The id of the page it is under; absent at the root. */
		parent: ctx.optional.string,
		/** Its order among its siblings, the lowest first. */
		position: ctx.integer({ min: 0, max: LAST }),
		/** The slugs from the root to it: `a/b/c`. */
		path: ctx.string,
		/** How many pages are above it: 0 at the root. */
		depth: ctx.integer({ min: 0 }),
	})),
	{
		unique: ["path"],
		derive: { path: rootPath, position: () => LAST, depth: () => 0 },
	},
) {
	/** Puts it under `parent`, at `path`. */
	placeAt(
		parent: string | undefined,
		position: number,
		path: string,
		depth: number,
	): this {
		return this.set("parent", parent)
			.set("position", position)
			.set("path", path)
			.set("depth", depth);
	}

	/** Gives it the slug of the entity, which this record does not declare. */
	reslug(slug: string): this {
		return this.set("slug" as "path", slug);
	}
}

/** The parent, the position and the path of a page. */
export const Tree = recordPluginOf("tree", TreeRecord, {
	description: "Where a page is in a tree: its parent, position and path.",
});
