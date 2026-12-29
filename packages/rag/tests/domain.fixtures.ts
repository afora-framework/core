import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { RagFormulas } from "@afora/rag/domain";
import { inMemoryVectorStore } from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const { retrievable } = RagFormulas.context;

class Article extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		body: ctx.text,
		status: ctx.text,
		draft: ctx.optional.text,
	})),
	{
		name: "Article",
		change: ["title", "body", "status"],
		formulas: [retrievable({ text: ["title", "body"], filters: ["status"] })],
	},
) {}

/** An application that keeps its articles in a store in memory. */
export function articlesOf(
	store = inMemoryVectorStore(),
	{ soft = false } = {},
) {
	const embedded: string[] = [];
	const fake = fakeEmbedder();
	const services = {
		embedder: () => ({
			name: fake.name,
			dimensions: fake.dimensions,
			embed: async (texts: readonly string[]) => {
				embedded.push(...texts);
				return fake.embed(texts);
			},
		}),
		vectorStore: () => store,
	};
	const Articles = repositoryOf({
		entity: Article,
		actions: [
			"create",
			"findById",
			"findCursor",
			"update",
			"delete",
			...(soft ? (["restore"] as const) : []),
		],
		...(soft ? { deletion: "soft" as const } : {}),
	});
	const Deliveries = deliveriesOf();
	const Content = commandOf({
		name: "Content",
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Articles, {
				path: "/articles",
				actions: ["create", "update", "delete"],
				access: {
					create: { public: true },
					update: { public: true },
					delete: { public: true },
					rebuild: { scopes: ["admin"] },
				},
			})(ctx),
			...(soft ? { restore: ctx.restore(Articles) } : {}),
		}),
	});
	const App = applicationOf({
		name: "articles",
		commands: { Content },
		repositories: { Articles, Deliveries },
		entities: { Article, Delivery },
		provider: inMemoryProvider(),
		services,
		delivery: { repository: Deliveries },
	});
	const run = async (
		operation:
			| "create"
			| "update"
			| "delete"
			| "restore"
			| "rebuild"
			| "reindex",
		input: object,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> => App.commands.Content.run(operation, input as never);
	/** The ids and metadata the store holds. */
	const held = async () => {
		const identity = await store.identity();
		if (!identity) return [];
		const hits = await store.search((await fake.embed(["x"]))[0] as number[], {
			limit: 1000,
		});
		return hits.sort((a, b) => (a.id < b.id ? -1 : 1));
	};
	return {
		App,
		run,
		held,
		store,
		embedded,
		drain: () => App.deliveries.drain(),
	};
}
