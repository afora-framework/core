import {
	applicationOf,
	blueprintBuilderOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { ContentFormulas } from "../src/index";

const { revisioned, translated } = ContentFormulas.context;

const I18n = localizedPluginOf({
	default: "pt",
	others: ["en", "es"],
	fallback: { es: ["en"] },
});
const localized = blueprintBuilderOf(Std, I18n);

class Article extends entityOf(
	localized((ctx) => ({
		slug: ctx.text,
		title: ctx.localizedOf(ctx.text),
		summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
		seo: localized((inner) => ({
			blocks: inner.listOf(
				localized((block) => ({ heading: block.localizedOf(block.text) })),
			),
		})),
	})),
	{ name: "Article", versioned: true, change: ["title", "summary", "seo"] },
) {}

class ArticleRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Article) })),
	{ name: "ArticleRevision", formulas: [revisioned, translated] },
) {}

export const translatedEntities = { Article, ArticleRevision };

/** A magazine in three languages over `provider`. */
export function magazineOf(provider: IRepositoryProvider = inMemoryProvider()) {
	const Articles = repositoryOf({
		entity: Article,
		actions: ["findById", "findPage", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: ArticleRevision,
		relations: [Articles],
		actions: [
			"findById",
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Magazine = commandOf({
		name: "Magazine",
		transaction: true,
		context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
		useCases: (ctx) => ({
			...resourceOf(Articles, {
				path: "/articles",
				actions: ["create"],
				access: { public: true },
			})(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					published: { public: true },
					publishedList: { public: true },
				},
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "magazine",
		commands: { Magazine },
		repositories: { Articles, Revisions },
		entities: translatedEntities,
		provider,
	});
	const run = async (
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Magazine.run(
			operation as never,
			input as never,
			{
				context: {},
			} as never,
		);
	return { App, run };
}

export type Magazine = ReturnType<typeof magazineOf>;

/** An article with Portuguese and English, and a summary in Portuguese alone. */
export async function articleOf({ run }: Magazine, slug = "one") {
	const { item } = await run("create", {
		slug,
		title: { pt: "Título", en: "Title" },
		summary: { pt: "Resumo" },
		seo: { blocks: [{ heading: { pt: "Um", en: "One", es: "Uno" } }] },
	});
	await run("revise", { entryId: item.id });
	return item.id as string;
}
