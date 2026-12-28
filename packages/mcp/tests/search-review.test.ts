import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { retrievalOf } from "../src/search-models";
import { projectOf } from "../src/server";
import { aforaSearchTool } from "../src/tools/search";
import { makeProject, removeProject } from "./project";
import { SPEC } from "./search-support";

const PACKAGES = resolve(import.meta.dir, "../..");
const FAKE = JSON.stringify(`${PACKAGES}/rag/src/fake-embedder.ts`);
const MEMORY = JSON.stringify(`${PACKAGES}/rag/src/memory-store.ts`);

const NEVER = "new Promise(() => {})";
/** A fake embedder that never answers when `when` says so. */
const hanging = (when: string) => `import { fakeEmbedder } from ${FAKE};
const fake = fakeEmbedder();
let calls = 0;
export default {
	name: fake.name,
	dimensions: fake.dimensions,
	embed(texts, options) {
		calls++;
		return ${when} ? ${NEVER} : fake.embed(texts, options);
	},
};`;

const MODULES = {
	"fake.ts": `export { fakeEmbedder as default } from ${FAKE};`,
	"hang.ts": hanging("true"),
	"hang-once.ts": hanging("calls === 1"),
	"hang-query.ts": hanging('options?.as === "query"'),
	"hang-project.ts": hanging(
		'texts.some((text) => text.startsWith("name: PlaceOrder"))',
	),
	"hang-load.ts": `export default () => ${NEVER};`,
	"hang-store.ts": `import { inMemoryVectorStore } from ${MEMORY};
export const vectorStore = { ...inMemoryVectorStore(), identity: () => ${NEVER} };`,
};

const dirs: string[] = [];
afterAll(() => Promise.all(dirs.map(removeProject)));

const project = async (spec: object = SPEC) => {
	const dir = await makeProject({
		"afora.json": JSON.stringify(spec),
		...MODULES,
	});
	dirs.push(dir);
	return dir;
};

type Found = {
	mode: string;
	reason?: string;
	hits: { kind: string; name: string }[];
};

/** The tool over `dir`, with short times for the build and for each call. */
const opened = async (
	dir: string,
	options: { embedder?: string; vectorStore?: string } = {},
	{ buildMs = 300, callMs = 300 } = {},
) => {
	const base = await projectOf({ project: dir, discover: false });
	const retrieval = retrievalOf(base.root, options, buildMs, callMs);
	return (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
		aforaSearchTool.handle(
			{ query: "place an order", scope: "project", ...args },
			{ ...base, ...(retrieval ? { retrieval } : {}), signal },
		) as Promise<Found>;
};

const late = (found: Found, said: RegExp) => {
	expect(found.mode).toBe("lexical");
	expect(found.reason).toMatch(said);
	expect(found.hits.length).toBeGreaterThan(0);
};

describe("afora_search with a model that never answers", () => {
	test("answers by words when documents are never embedded, and leaves no lock (#399)", async () => {
		const dir = await project();
		const ask = await opened(dir, { embedder: "hang.ts" });
		late(await ask(), /embedder did not answer in time/);
		expect(await readdir(join(dir, ".afora/rag"))).toEqual([]);
	}, 10_000);

	test("answers by words when only the query is never embedded (#399)", async () => {
		const ask = await opened(await project(), { embedder: "hang-query.ts" });
		late(await ask(), /embedder did not answer in time/);
	}, 10_000);

	test("leaves the queue free for the next search (#399)", async () => {
		const ask = await opened(await project(), { embedder: "hang-once.ts" });
		late(await ask(), /did not answer/);
		expect((await ask()).mode).toBe("hybrid");
	}, 10_000);

	test("does not make a search of the docs wait for the project (#399)", async () => {
		const ask = await opened(
			await project(),
			{ embedder: "hang-project.ts" },
			{ buildMs: 100, callMs: 60_000 },
		);
		const cancelled = new AbortController();
		const stuck = ask({}, cancelled.signal);
		stuck.catch(() => {});
		await Bun.sleep(300);
		const found = await ask({ scope: "docs" });
		expect(found.hits.length).toBeGreaterThan(0);
		cancelled.abort();
		await expect(stuck).rejects.toThrow("cancelled");
	}, 30_000);

	test("does not wait in line past its own time (#399)", async () => {
		const ask = await opened(await project(), { embedder: "hang.ts" });
		const started = Date.now();
		const both = await Promise.all([ask(), ask()]);
		for (const found of both) expect(found.mode).toBe("lexical");
		expect(Date.now() - started).toBeLessThan(550);
	}, 10_000);

	test("answers by words when the module or the vector store never answers (#399)", async () => {
		const load = await opened(await project(), { embedder: "hang-load.ts" });
		late(await load(), /--embedder did not load in time/);
		const store = await opened(await project(), {
			embedder: "fake.ts",
			vectorStore: "hang-store.ts",
		});
		late(await store(), /vector store did not answer in time/);
	}, 10_000);
});

/** A project whose names the documentation also uses. */
const NAMED = {
	...SPEC,
	entities: {
		...SPEC.entities,
		Team: { fields: { name: "string" } },
		File: { fields: { name: "string" } },
		Payment: { fields: { total: "integer" } },
	},
	useCases: {
		...SPEC.useCases,
		ORDER: { repository: "Orders", generic: "create" },
	},
};

describe("afora_search of an exact name of the project", () => {
	const names = async (embedder?: string) => {
		const ask = await opened(
			await project(NAMED),
			embedder ? { embedder } : {},
			{ buildMs: 30_000, callMs: 30_000 },
		);
		for (const name of ["Team", "File", "Payment", "PlaceOrder"]) {
			const { hits, mode } = await ask({ query: name, scope: "all" });
			expect(mode).toBe(embedder ? "hybrid" : "lexical");
			expect(hits[0]?.name).toBe(name);
		}
		const first = async (query: string) => {
			const { hits } = await ask({ query, scope: "all", limit: 3 });
			return hits.slice(0, 2).map((hit) => `${hit.kind}:${hit.name}`);
		};
		// the case as written comes first, then the case ignored
		expect(await first("Order")).toEqual(["entity:Order", "useCase:ORDER"]);
		expect(await first("ORDER")).toEqual(["useCase:ORDER", "entity:Order"]);
		const one = await ask({ query: "team", scope: "all", limit: 1 });
		expect(one.hits[0]?.name).toBe("Team");
	};

	test("puts it first, by words (#399)", () => names(), 60_000);
	test("puts it first, by meaning (#399)", () => names("fake.ts"), 60_000);
});

describe("afora_search of an afora.json with issues and no index", () => {
	const broken = { ...SPEC, repositories: {} };

	test("ranks the project by words, and says so (#399)", async () => {
		const dir = await project(broken);
		const ask = await opened(dir, { embedder: "fake.ts" });
		late(await ask(), /no index of the project/);
		expect(existsSync(join(dir, ".afora"))).toBe(false);
	});

	test("says so when the docs were ranked by meaning (#399)", async () => {
		const ask = await opened(
			await project(broken),
			{ embedder: "fake.ts" },
			{ buildMs: 30_000, callMs: 30_000 },
		);
		const found = await ask({ scope: "all" });
		expect(found.mode).toBe("hybrid");
		expect(found.reason).toMatch(/no index of the project/);
	}, 30_000);
});

describe("afora_search with an index whose vectors cannot be used", () => {
	const vector = (values: number[]) =>
		Buffer.from(new Float32Array(values).buffer).toString("base64");

	test.each([
		["not finite", (length: number) => Array(length).fill(Number.NaN)],
		["infinite", (length: number) => Array(length).fill(Infinity)],
		["of another length", (length: number) => Array(length - 1).fill(1)],
	])("builds it again when they are %s (#399)", async (_, values) => {
		const dir = await project();
		const ask = await opened(dir, { embedder: "fake.ts" });
		await ask();
		const path = join(dir, ".afora/rag/index.json");
		const index = JSON.parse(await readFile(path, "utf8"));
		const bad = vector(values(index.dimensions));
		for (const entry of index.chunks) entry.vector = bad;
		await writeFile(path, JSON.stringify(index));
		const found = await ask();
		expect(found).toMatchObject({ mode: "hybrid" });
		expect(found.reason).toBeUndefined();
		const rebuilt = JSON.parse(await readFile(path, "utf8"));
		expect(rebuilt.chunks[0].vector).not.toBe(bad);
	});
});
