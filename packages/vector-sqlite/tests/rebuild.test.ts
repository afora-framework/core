/** `rebuild` of retrievable over this store finds what has no row with `ids`. */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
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
import { fakeEmbedder } from "@afora/rag/testing";
import { sqliteVectorStore } from "@afora/vector-sqlite";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

const { retrievable } = RagFormulas.context;

class Article extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Article", formulas: [retrievable({ text: ["title"] })] },
) {}

test("rebuild removes the chunks of rows that are gone, past one page of ids (#398)", async () => {
	const store = sqliteVectorStore({
		path: join(temporaryFolder(), "vectors.db"),
	});
	const pages: number[] = [];
	let searches = 0;
	const fake = fakeEmbedder({ dimensions: 8 });
	const Articles = repositoryOf({
		entity: Article,
		actions: ["create", "findById", "findCursor"],
	});
	const Deliveries = deliveriesOf();
	const app = applicationOf({
		name: "articles",
		commands: {
			Content: commandOf({
				name: "Content",
				transaction: true,
				useCases: (ctx) => ({
					...resourceOf(Articles, {
						path: "/articles",
						actions: ["create"],
						access: {
							create: { public: true },
							rebuild: { public: true },
						},
					})(ctx),
				}),
			}),
		},
		repositories: { Articles, Deliveries },
		entities: { Article, Delivery },
		provider: inMemoryProvider(),
		services: {
			embedder: () => fake,
			vectorStore: () => ({
				...store,
				ids: async (...args: Parameters<NonNullable<typeof store.ids>>) => {
					const page = (await store.ids?.(...args)) ?? [];
					pages.push(page.length);
					return page;
				},
				search: (...args: Parameters<typeof store.search>) => {
					searches++;
					return store.search(...args);
				},
			}),
		},
		delivery: { repository: Deliveries },
	});
	const run = (operation: "create" | "rebuild", input: object) =>
		app.commands.Content.run(operation, input as never);
	await run("create", { title: "one" });
	await run("create", { title: "two" });
	await app.deliveries.drain();
	const kept = await store.ids?.({}, { limit: 10 });
	expect(kept).toHaveLength(2);
	// 25 rows that are gone, of 60 chunks each: they fill more than one page
	await store.upsert(
		Array.from({ length: 1500 }, (_, at) => {
			const row = `gone${Math.floor(at / 60)}`;
			return {
				id: `Article:${row}:${at % 60}`,
				vector: [1, 0, 0, 0, 0, 0, 0, 0],
				metadata: { entity: "Article", row },
			};
		}),
	);

	await run("rebuild", {});

	expect(await store.ids?.({}, { limit: 1000 })).toEqual(kept as string[]);
	expect(pages[0]).toBe(1000);
	expect(pages.length).toBeGreaterThan(1);
	expect(searches).toBe(0);
});
