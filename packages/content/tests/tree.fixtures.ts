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

const treeEntities = { Page };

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
