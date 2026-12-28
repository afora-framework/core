import {
	clearableOf,
	listOf,
	optionalOf,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { fields, inputs, metaOf, type RunOptions, type Target } from "./shared";
import { checkTree, ORDER, type Page, type Pages, pagesOf } from "./tree";
import { fitsPath, isSlug, LAST, PATH_LIMIT, SLUG_RULE } from "./tree-records";

/** The most pages a move rewrites below the one it moves, and a reorder places. */
const MOST = 1000;

const conflict = (source: string, message: string): never => {
	throw new UseCaseEntityConflict({ source, message });
};

const changed = (source: string): never =>
	conflict(
		source,
		"The tree changed while this call was made: read it and ask again.",
	);

const absent = (source: string): never => {
	throw new UseCaseEntityNotFound({ source });
};

/** Every page under `id`, a parent before its children. */
async function below(pages: Pages, id: string): Promise<Page[]> {
	const found: Page[] = [];
	const seen = new Set([id]);
	let frontier = [id];
	while (frontier.length > 0) {
		const next = await pages.findMany({
			where: { parent: { in: frontier } },
			orderBy: ORDER,
			limit: MOST + 1 - found.length,
		});
		const fresh = next.filter((page) => !seen.has(page.id));
		for (const page of fresh) seen.add(page.id);
		found.push(...fresh);
		if (found.length > MOST) {
			conflict(
				"move",
				`A move rewrites at most ${MOST} pages below the one it moves: move some of them first.`,
			);
		}
		frontier = fresh.map((page) => page.id);
	}
	return found;
}

/**
 * The ids from `from` to the root, and `beyond`, the id the walk could not go
 * past: of a page that is not there, or one seen before. Absent at the root.
 */
async function chainOf(pages: Pages, from: string | undefined) {
	const chain: string[] = [];
	let at = from;
	while (at !== undefined && !chain.includes(at)) {
		const page = await pages.findById(at);
		if (page === undefined) break;
		chain.push(at);
		at = page.parent;
	}
	return { chain, beyond: at };
}

const sameIds = (
	pages: readonly { readonly id: string }[],
	ids: readonly string[],
): boolean => {
	const known = new Set(ids);
	return pages.length === known.size && pages.every(({ id }) => known.has(id));
};

/** In one order for every call, so that two never hold a row the other waits for. */
const ordered = (ids: readonly string[]): string[] => [...new Set(ids)].sort();

interface Move {
	readonly id: string;
	readonly parent?: string | null;
	readonly position?: number;
	readonly slug?: string;
}

/**
 * What a move rewrites, read without holding anything: the rows to lock are
 * the one moved, every page above the new parent and, when the paths change,
 * every page below the one moved.
 */
async function planMove(input: Move, run: RunOptions) {
	const pages = pagesOf(run);
	const page = (await pages.findById(input.id)) ?? absent("move");
	const parent =
		input.parent === undefined ? page.parent : (input.parent ?? undefined);
	const slug = input.slug ?? page.slug;
	if (!isSlug(slug)) {
		conflict("move", SLUG_RULE);
	}
	const above = await chainOf(pages, parent);
	if (parent !== undefined && above.chain[0] !== parent) absent("move");
	if (above.chain.includes(page.id)) {
		conflict("move", "A page cannot be under itself, nor under one below it.");
	}
	const relocated = parent !== page.parent || slug !== page.slug;
	const under = relocated
		? (await below(pages, page.id)).map(({ id }) => id)
		: [];
	return {
		id: page.id,
		from: page.parent,
		slugFrom: page.slug,
		parent,
		slug,
		relocated,
		under,
		...above,
		ids: ordered([page.id, ...above.chain, ...under]),
	};
}

/**
 * Reads again what it holds, refuses when it is not what was planned, and
 * writes the page and every page below it.
 */
async function applyMove(
	plan: Awaited<ReturnType<typeof planMove>>,
	held: readonly Page[],
	input: Move,
	run: RunOptions,
): Promise<Page> {
	const pages = pagesOf(run);
	const rows = new Map(held.map((row) => [row.id, row]));
	const page = rows.get(plan.id);
	if (
		page === undefined ||
		page.parent !== plan.from ||
		page.slug !== plan.slugFrom
	) {
		return changed("move");
	}
	// The pages above are those that were seen: no other move made a cycle.
	let at = plan.parent;
	for (const id of plan.chain) {
		const row = rows.get(id);
		if (at !== id || row === undefined) return changed("move");
		at = row.parent;
	}
	if (at !== plan.beyond) return changed("move");
	// No page came under it, or left, before it was held.
	const under = plan.relocated ? await below(pages, page.id) : [];
	if (!sameIds(under, plan.under)) return changed("move");

	const above = plan.parent === undefined ? undefined : rows.get(plan.parent);
	const position =
		input.position ?? (plan.parent === plan.from ? page.position : LAST);
	const path = above ? `${above.path}/${plan.slug}` : plan.slug;
	if (!fitsPath(path)) conflict("move", PATH_LIMIT);
	const moved = page.placeAt(
		plan.parent,
		position,
		path,
		above ? above.depth + 1 : 0,
	);
	const saved = await pages.update(
		plan.slug === plan.slugFrom ? moved : moved.reslug(plan.slug),
	);
	const placed = new Map([[saved.id, saved]]);
	for (const { id } of under) {
		const row = rows.get(id);
		const over = placed.get(row?.parent as string);
		if (row === undefined || over === undefined) return changed("move");
		const longer = `${over.path}/${row.slug}`;
		// Nothing of the move is kept: the command is one transaction.
		if (!fitsPath(longer)) conflict("move", PATH_LIMIT);
		const next = row.placeAt(row.parent, row.position, longer, over.depth + 1);
		placed.set(id, await pages.update(next));
	}
	return saved;
}

/** The pages with one parent, or those of the root: at most one more than a reorder places. */
const siblingsOf = (pages: Pages, parent: string | undefined) =>
	pages.findMany({
		where: parent === undefined ? { depth: 0 } : { parent },
		orderBy: ORDER,
		limit: MOST + 1,
	});

interface Reorder {
	readonly parent?: string;
	readonly ids: readonly string[];
}

async function planReorder(input: Reorder, run: RunOptions) {
	const pages = pagesOf(run);
	if (input.parent !== undefined && !(await pages.findById(input.parent))) {
		absent("reorder");
	}
	const siblings = await siblingsOf(pages, input.parent);
	if (input.ids.length !== siblings.length || !sameIds(siblings, input.ids)) {
		conflict(
			"reorder",
			`ids must be those of every page there, each once, and there are at most ${MOST}.`,
		);
	}
	return {
		ids: ordered([
			...input.ids,
			...(input.parent === undefined ? [] : [input.parent]),
		]),
	};
}

async function applyReorder(
	held: readonly Page[],
	input: Reorder,
	run: RunOptions,
): Promise<Page[]> {
	const pages = pagesOf(run);
	const rows = new Map(held.map((row) => [row.id, row]));
	// Held now, and still the pages there.
	const siblings = await siblingsOf(pages, input.parent);
	if (!sameIds(siblings, input.ids)) return changed("reorder");
	const saved: Page[] = [];
	for (const [position, id] of input.ids.entries()) {
		const row = rows.get(id);
		if (row === undefined || row.parent !== input.parent) {
			return changed("reorder");
		}
		saved.push(
			row.position === position
				? row
				: await pages.update(
						row.placeAt(row.parent, position, row.path, row.depth),
					),
		);
	}
	return saved;
}

/** Locks the rows of `$plan.ids` one by one, in their order: what a command without a transaction is refused for. */
const holdingRows = {
	each: "$plan.ids",
	item: "rowId",
	steps: [
		{ find: "repository.findById", args: ["$rowId"], lock: true, as: "row" },
	],
	collect: "$row",
	as: "held",
};

const ACTIONS = ["findById", "findMany", "update"] as const;

const slugOf = (target: Target) => target.field("slug").input.field;

/** Puts a page under another, or renames it, with every page below it. */
export const move = useCasePluginOf("move", {
	description:
		"Puts a page under a parent, at a position and with a slug, and rewrites the paths of every page below it, all or nothing.",
	requires: { actions: ACTIONS, plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		const id = target.field("id").field;
		return {
			...metaOf(target, options, "Move"),
			blueprint: fields(() => ({
				id,
				/** `null` is the root; left out, the page stays under its parent. */
				parent: clearableOf(id),
				position: optionalOf(inputs.position),
				slug: optionalOf(slugOf(target)),
			})),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				{ run: "plan", fn: planMove, args: ["$input"], as: "plan" },
				holdingRows,
				{
					run: "apply",
					fn: applyMove,
					args: ["$plan", "$held", "$input"],
					as: "saved",
				},
				{ return: { item: "$saved" } },
			],
		};
	},
});

/** Gives every page of one parent its order. */
export const reorder = useCasePluginOf("reorder", {
	description:
		"Orders the pages under a page, or those at the root, as their ids are given: every one of them, each once.",
	requires: { actions: ACTIONS, plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		const id = target.field("id").field;
		return {
			...metaOf(target, options, "Reorder"),
			blueprint: fields(() => ({
				parent: optionalOf(id),
				ids: listOf(id, { maxItems: MOST }),
			})),
			response: fields(() => ({ items: listOf(target.entity) })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				{ run: "plan", fn: planReorder, args: ["$input"], as: "plan" },
				holdingRows,
				{
					run: "apply",
					fn: applyReorder,
					args: ["$held", "$input"],
					as: "saved",
				},
				{ return: { items: "$saved" } },
			],
		};
	},
});
