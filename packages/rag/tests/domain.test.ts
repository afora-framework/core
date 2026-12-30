/** The formula `retrievable`: what it refuses, and the index it keeps. */
import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { RagFormulas } from "@afora/rag/domain";
import { inMemoryVectorStore } from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";
import { indexRow, pruneRows } from "../src/domain-index";
import { articlesOf } from "./domain.fixtures";

const { retrievable } = RagFormulas.context;

// biome-ignore lint/suspicious/noExplicitAny: any entity
const serve = (entity: any, access: object) =>
	commandOf({
		name: "Notes",
		useCases: (ctx) => ({
			...resourceOf(
				repositoryOf({ entity, actions: ["findById", "findCursor"] }),
				{ path: "/notes", actions: [], access } as never,
			)(ctx),
		}),
	});

const declare = (options: object) => () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			secret: ctx.password,
			count: ctx.integer,
			row: ctx.text,
			shop: blueprintOf((inner) => ({ key: inner.password })),
		})),
		{ name: "Note", formulas: [retrievable(options as never)] },
	) {}
	serve(Note, { rebuild: { public: true } });
	return Note;
};

describe("retrievable", () => {
	test("refuses a key the entity does not have, naming it (#402)", () => {
		expect(declare({ text: ["subtitle"] })).toThrow('"subtitle"');
		expect(declare({ text: ["title"], filters: ["kind"] })).toThrow('"kind"');
	});

	test("refuses a key of a kind it cannot take (#402)", () => {
		expect(declare({ text: ["count"] })).toThrow('"count"');
		expect(declare({ text: ["shop"] })).toThrow('"shop"');
		expect(declare({ text: ["title"], filters: ["shop"] })).toThrow('"shop"');
	});

	test("refuses a sensitive key in either list, naming it (#403)", () => {
		expect(declare({ text: ["secret"] })).toThrow("secret");
		expect(declare({ text: ["title"], filters: ["secret"] })).toThrow("secret");
	});

	test("refuses a filter with a name the index keeps (#403)", () => {
		expect(declare({ text: ["title"], filters: ["row"] })).toThrow('"row"');
	});

	test("asks who may rebuild (#402)", () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				name: "Note",
				formulas: [retrievable({ text: ["title"] })],
			},
		) {}
		expect(() => serve(Note, undefined as never)).toThrow("rebuild");
	});
});

const article = { title: "Refunds", body: "Money back.", status: "live" };

describe("the index of retrievable", () => {
	test("has the chunks of a row once its event is delivered (#402)", async () => {
		const app = articlesOf();
		const { item } = await app.run("create", { ...article, draft: "unseen" });
		expect(await app.held()).toEqual([]);
		await app.drain();
		const [hit, ...rest] = await app.held();
		expect(rest).toEqual([]);
		expect(hit?.id).toBe(`Article:${item.id}:0`);
		expect(hit?.metadata).toEqual({
			entity: "Article",
			row: item.id,
			status: "live",
		});
		expect(app.embedded).toEqual(["title: Refunds\n\nbody: Money back."]);
	});

	test("cuts a long text and drops the tail a shorter one leaves (#402)", async () => {
		const app = articlesOf();
		const long = ["a", "b", "c"].map((c) => c.repeat(1500)).join("\n\n");
		const { item } = await app.run("create", { ...article, body: long });
		await app.drain();
		expect((await app.held()).map((hit) => hit.id)).toEqual(
			[0, 1, 2].map((at) => `Article:${item.id}:${at}`),
		);
		for (const text of app.embedded)
			expect(text.length).toBeLessThanOrEqual(2000);
		await app.run("update", { id: item.id, body: "short" });
		await app.drain();
		expect((await app.held()).map((hit) => hit.id)).toEqual([
			`Article:${item.id}:0`,
		]);
	});

	test("removes a row that is gone, in whatever order its events run (#402)", async () => {
		const app = articlesOf();
		const { item } = await app.run("create", article);
		await app.run("update", { id: item.id, title: "Other" });
		await app.run("delete", { id: item.id });
		await app.drain();
		expect(await app.held()).toEqual([]);
		expect(app.embedded).toEqual([]);
	});

	test("a restored row is retrieved again without rebuild (#913)", async () => {
		const app = articlesOf(undefined, { soft: true });
		const { item } = await app.run("create", article);
		await app.drain();
		await app.run("delete", { id: item.id });
		await app.drain();
		expect(await app.held()).toEqual([]);
		await app.run("restore", { id: item.id });
		await app.drain();
		expect((await app.held()).map((hit) => hit.id)).toEqual([
			`Article:${item.id}:0`,
		]);
	});

	test("reads the row again when it changed while being embedded (#402)", async () => {
		const store = inMemoryVectorStore();
		let status = "live";
		await indexRow(
			{ findById: async (id) => ({ id, title: "Refunds", status }) },
			"1",
			{
				embedder: fakeEmbedder(),
				store: {
					...store,
					upsert: async (items) => {
						await store.upsert(items);
						status = "old";
					},
				},
			},
			{ entity: "Article", text: ["title"], filters: ["status"] },
		);
		const [hit] = await store.search(
			(await fakeEmbedder().embed(["x"]))[0] as number[],
			{ limit: 1 },
		);
		expect(hit?.metadata.status).toBe("old");
	});

	test("is not written by a call that is not a delivery (#402)", async () => {
		const app = articlesOf();
		const { item } = await app.run("create", article);
		await expect(app.run("reindex", { id: item.id })).rejects.toThrow();
		expect(app.embedded).toEqual([]);
	});
});

describe("the stored form of retrievable", () => {
	const indexed = {
		entity: "Note",
		text: ["title"],
		filters: ["status"],
		owner: "ownerId",
		tenant: "shopId",
	};
	const embedder = fakeEmbedder();
	const rowOf = (id: string, shopId: string) => ({
		id,
		shopId,
		ownerId: "u1",
		title: "Refunds",
		status: "live",
	});
	const rowsOf = (...rows: ReturnType<typeof rowOf>[]) => ({
		findById: async (id: string) => rows.find((row) => row.id === id),
	});

	test("keeps the chunk ids and the metadata a store holds (#404)", async () => {
		const store = inMemoryVectorStore();
		const rows = rowsOf(rowOf("r1", "shop:1"));
		await indexRow(rows, "r1", { embedder, store }, indexed, "shop:1");
		const hits = await store.search(
			Array.from({ length: embedder.dimensions }, () => 0),
			{ limit: 10 },
		);
		expect(hits.map(({ id, metadata }) => ({ id, metadata }))).toEqual([
			{
				id: "Note:shop%3A1:r1:0",
				metadata: {
					entity: "Note",
					row: "r1",
					status: "live",
					owner: "u1",
					tenant: "shop:1",
				},
			},
		]);
	});

	test("the ids of one tenant do not hold those of another (#404)", async () => {
		const store = inMemoryVectorStore();
		const services = { embedder, store };
		const rows = rowsOf(rowOf("r1", "a"), rowOf("r2", "b"));
		await indexRow(rows, "r1", services, indexed, "a");
		await indexRow(rows, "r2", services, indexed, "b");
		const listed: unknown[] = [];
		const spy = {
			...store,
			ids: async (options: { filter?: object; limit: number }) => {
				const page = (await store.ids?.(options as never)) ?? [];
				listed.push([options.filter, page]);
				return page;
			},
		};
		// both rows are gone: only those of the tenant of the call are removed
		await pruneRows(rowsOf(), { embedder, store: spy }, indexed, "a");
		expect(listed).toEqual([
			[{ entity: "Note", tenant: "a" }, ["Note:a:r1:0"]],
		]);
		expect(await store.ids?.({ limit: 10 })).toEqual(["Note:b:r2:0"]);
	});
});

describe("rebuild", () => {
	const seeded = async (count: number) => {
		const app = articlesOf();
		const ids: string[] = [];
		for (let at = 0; at < count; at++) {
			ids.push(
				(await app.run("create", { ...article, title: `n${at}` })).item.id,
			);
		}
		return { app, ids };
	};

	test("pages every row and goes on from where it stopped (#402)", async () => {
		const { app } = await seeded(130);
		const first = await app.run("rebuild", {});
		expect(first.indexed).toBe(100);
		expect(await app.held()).toHaveLength(100);
		const last = await app.run("rebuild", { after: first.next });
		expect(last).toEqual({ indexed: 30 });
		expect(await app.held()).toHaveLength(130);
	});

	test("removes the chunks that have no row (#402)", async () => {
		const { app, ids } = await seeded(2);
		await app.drain();
		await app.store.upsert([
			{
				id: "Article:gone:0",
				vector: Array.from(
					{ length: (await app.store.identity())?.dimensions ?? 0 },
					() => 1,
				),
				metadata: { entity: "Article", row: "gone" },
			},
		]);
		await app.run("rebuild", {});
		expect((await app.held()).map((hit) => hit.id).sort()).toEqual(
			ids.map((id) => `Article:${id}:0`).sort(),
		);
	});

	test("clears a store of another embedder only with force (#402)", async () => {
		const { app } = await seeded(1);
		await app.store.clear();
		await app.store.claim({ embedder: "old", dimensions: 3 });
		await expect(app.run("rebuild", {})).rejects.toThrow("old");
		expect((await app.store.identity())?.embedder).toBe("old");
		await app.run("rebuild", { force: true });
		expect((await app.store.identity())?.embedder).not.toBe("old");
		expect(await app.held()).toHaveLength(1);
	});

	test("removes rowless chunks of a store that lists no ids (#402)", async () => {
		const { ids: _ids, ...store } = inMemoryVectorStore();
		const app = articlesOf(store);
		await app.run("create", article);
		await app.drain();
		await app.store.upsert([
			{
				id: "Article:gone:0",
				vector: Array.from(
					{ length: (await app.store.identity())?.dimensions ?? 0 },
					() => 1,
				),
				metadata: { entity: "Article", row: "gone" },
			},
		]);
		await app.run("rebuild", {});
		expect(await app.held()).toHaveLength(1);
	});

	test("keeps the chunks of a row made again while they were being judged (#402)", async () => {
		const store = inMemoryVectorStore();
		const services = { embedder: fakeEmbedder(), store };
		const indexed = { entity: "A", text: ["title"], filters: [] };
		const row = (id: string) => ({ id, title: `title ${id}` });
		const rows = { findById: async (id: string) => row(id) };
		await indexRow(rows, "a", services, indexed);
		await indexRow(rows, "b", services, indexed);
		// gone when first read, there again before anything is removed
		let reads = 0;
		await pruneRows(
			{
				findById: async (id) =>
					id === "a" && reads++ === 0 ? undefined : row(id),
			},
			services,
			indexed,
		);
		expect((await store.ids?.({ limit: 10 }))?.sort()).toEqual([
			"A:a:0",
			"A:b:0",
		]);
	});

	test("keeps the owner of a row in the metadata (#403)", async () => {
		const store = inMemoryVectorStore();
		await indexRow(
			{ findById: async (id) => ({ id, title: "Mine", ownerId: "u1" }) },
			"1",
			{ embedder: fakeEmbedder(), store },
			{ entity: "Note", text: ["title"], filters: [], owner: "ownerId" },
		);
		const [hit] = await store.search(
			(await fakeEmbedder().embed(["x"]))[0] as number[],
			{ limit: 1 },
		);
		expect(hit?.metadata).toEqual({ entity: "Note", row: "1", owner: "u1" });
	});
});

describe("what retrieval tells the embedder (#398)", () => {
	test("documents for the index and rebuild, a query for a search (#398)", async () => {
		const fake = fakeEmbedder();
		const asked: (string | undefined)[] = [];
		const store = inMemoryVectorStore();
		const services = {
			store,
			embedder: {
				name: fake.name,
				dimensions: fake.dimensions,
				embed: (texts: readonly string[], options?: { as?: string }) => {
					asked.push(options?.as);
					return fake.embed(texts);
				},
			},
		};
		await indexRow(
			{ findById: async (id) => ({ id, title: "Refunds" }) },
			"1",
			services,
			{ entity: "Article", text: ["title"], filters: [] },
		);
		expect(asked).toEqual(["document"]);
	});
});
