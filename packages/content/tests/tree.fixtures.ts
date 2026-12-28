import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { ContentFormulas } from "../src/index";

const { tree } = ContentFormulas.context;

class Page extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.text, title: ctx.text })),
	{ name: "Page", versioned: true, change: ["title"], formulas: [tree] },
) {}

export const treeEntities = { Page };

/** A site of pages over `provider`. */
export function siteOf(provider: IRepositoryProvider = inMemoryProvider()) {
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
	const Site = commandOf({
		name: "Site",
		transaction: true,
		useCases: resourceOf(Pages, {
			path: "/pages",
			actions: ["create", "get", "update"],
			access: {
				create: { public: true },
				get: { public: true },
				update: { public: true },
				move: { public: true },
				reorder: { public: true },
				removePage: { public: true },
			},
		} as never),
	});
	const App = applicationOf({
		name: "site",
		commands: { Site },
		repositories: { Pages },
		entities: treeEntities,
		provider,
	});
	const run = async (
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Site.run(operation as never, input as never, {} as never);
	/** A page at the root, by its slug; gives its id. */
	const page = async (slug: string): Promise<string> =>
		(await run("create", { slug, title: slug })).item.id;
	/** Every page as it is stored. */
	const stored = () => App.repositories.Pages.findMany({});
	return { App, repositories: App.repositories, run, page, stored };
}

export type Site = ReturnType<typeof siteOf>;

/** A page of `slug` under `parent`. */
export async function under(
	site: Site,
	slug: string,
	parent: string,
): Promise<string> {
	const id = await site.page(slug);
	await site.run("move", { id, parent });
	return id;
}

/** Every path, in order. */
export const paths = async ({ stored }: Site): Promise<string[]> =>
	(await stored()).map(({ path }) => path).sort();

/**
 * What is wrong with the tree as stored, one line each: nothing for a tree
 * with no cycle, no page under a missing one, and each path and depth that of
 * its parent with its slug.
 */
export async function brokenIn({ stored }: Site): Promise<string[]> {
	const pages = await stored();
	const byId = new Map(pages.map((page) => [page.id, page]));
	const broken: string[] = [];
	if (new Set(pages.map(({ path }) => path)).size !== pages.length) {
		broken.push("two pages have one path");
	}
	for (const page of pages) {
		const parent =
			page.parent === undefined ? undefined : byId.get(page.parent);
		if (page.parent !== undefined && parent === undefined) {
			broken.push(`${page.path}: its parent is not there`);
			continue;
		}
		const path = parent ? `${parent.path}/${page.slug}` : page.slug;
		const depth = parent ? parent.depth + 1 : 0;
		if (page.path !== path || page.depth !== depth) {
			broken.push(`${page.path} (${page.depth}) should be ${path} (${depth})`);
		}
		const seen = new Set<string>();
		for (let at = page.parent; at !== undefined; at = byId.get(at)?.parent) {
			if (seen.has(at) || at === page.id) {
				broken.push(`${page.path} is in a cycle`);
				break;
			}
			seen.add(at);
		}
	}
	return broken;
}
