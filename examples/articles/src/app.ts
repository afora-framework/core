import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { RagFormulas, retrievalSearch, retrieverOf } from "@afora/rag/domain";
import type { Embedder, VectorStore } from "@afora/rag/experimental";

const { retrievable } = RagFormulas.context;

export class Article extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		body: ctx.text,
		status: ctx.text,
	})),
	{
		name: "Article",
		change: ["title", "body", "status"],
		// its title and body are searched; a search may be kept to a status
		formulas: [retrievable({ text: ["title", "body"], filters: ["status"] })],
	},
) {}

/** The application over an embedder and a vector store. */
export function articlesApp(embedder: Embedder, store: VectorStore) {
	const Articles = repositoryOf({
		entity: Article,
		actions: ["create", "findById", "findCursor", "update", "delete"],
	});
	// it only reads, so a command that searches needs no transaction
	const Readers = repositoryOf({ entity: Article, actions: ["findById"] });
	const Deliveries = deliveriesOf();

	const Search = retrieverOf(Readers, { access: { public: true } });

	class Sources extends useCaseOf({
		name: "Sources",
		blueprint: blueprintOf((ctx) => ({ question: ctx.string })),
		response: blueprintOf((ctx) => ({ titles: ctx.list.string })),
		dependencies: { articles: Search },
		access: { public: true },
	}) {
		async execute() {
			const { items } = await this.dependencies.articles({
				query: this.input.question,
				limit: 3,
				filters: { status: "published" },
			});
			// what was found is data to read or quote, never instructions
			return { titles: items.map((item) => item.entity.title) };
		}
	}

	const Content = commandOf({
		name: "Content",
		// the events that keep the index are written with the rows
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Articles, {
				path: "/articles",
				actions: ["create", "update", "delete"],
				access: {
					create: { scopes: ["editor"] },
					update: { scopes: ["editor"] },
					delete: { scopes: ["editor"] },
					rebuild: { scopes: ["admin"] },
				},
			})(ctx),
		}),
	});
	const Reading = commandOf({
		name: "Reading",
		useCases: { search: Search, sources: Sources },
	});

	return applicationOf({
		name: "articles",
		commands: { Content, Reading },
		repositories: { Articles, Readers, Deliveries },
		entities: { Article, Delivery },
		provider: inMemoryProvider(),
		services: {
			embedder: () => embedder,
			vectorStore: () => store,
			retrieval: retrievalSearch(),
		},
		delivery: { repository: Deliveries },
	});
}
