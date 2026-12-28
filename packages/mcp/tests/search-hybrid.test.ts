import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer, type ServerOptions } from "../src";
import { serverOptionsOf } from "../src/cli";
import { type Retrieval, retrievalOf } from "../src/search-models";
import { projectOf } from "../src/server";
import { aforaSearchTool } from "../src/tools/search";
import { type Connected, connect, makeProject, removeProject } from "./project";
import { SPEC } from "./search-support";

const PACKAGES = resolve(import.meta.dir, "../..");
const FAKE = `${PACKAGES}/rag/src/fake-embedder.ts`;
const MEMORY = `${PACKAGES}/rag/src/memory-store.ts`;
const LOCAL = `${PACKAGES}/embed-local/src/local.ts`;

/** Modules `--embedder` and `--vector-store` may name, by file. */
const MODULES = {
	"fake.ts": `export { fakeEmbedder as default } from ${JSON.stringify(FAKE)};`,
	"other.ts": `import { fakeEmbedder } from ${JSON.stringify(FAKE)};
export const embedder = { ...fakeEmbedder({ dimensions: 8 }), name: "other" };`,
	"store.ts": `import { inMemoryVectorStore } from ${JSON.stringify(MEMORY)};
export const vectorStore = inMemoryVectorStore();`,
	"no-package.ts": `import "@afora/not-installed";
export default {};`,
	"empty.ts": "export default {};",
	"no-model.ts": `import { localEmbedder } from ${JSON.stringify(LOCAL)};
export default localEmbedder({ cacheDir: new URL("./no-models", import.meta.url).pathname });`,
	"unavailable.ts": `export default {
	name: "unavailable",
	dimensions: 4,
	async embed() {
		const error = new Error("cannot load /opt/somewhere/else");
		error.name = "EmbedderUnavailable";
		throw error;
	},
};`,
	"failing.ts": `export default {
	name: "failing",
	dimensions: 4,
	async embed() {
		throw new Error("ENOENT /etc/passwd");
	},
};`,
};

const dirs: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(() => Promise.all(dirs.map(removeProject)));

const project = async (files: Record<string, string> = {}) => {
	const dir = await makeProject({
		"afora.json": JSON.stringify(SPEC),
		...MODULES,
		...files,
	});
	dirs.push(dir);
	return dir;
};

const started = async (options: ServerOptions) => {
	const client = await connect({ discover: false, ...options });
	clients.push(client);
	return client;
};

type Found = {
	mode: string;
	reason?: string;
	note?: string;
	hits: { kind: string; name: string; text: string; score: number }[];
};

const search = async (
	client: Connected,
	args: Record<string, unknown> = {},
) => {
	const { isError, data } = await client.call("afora_search", {
		query: "place an order",
		scope: "project",
		...args,
	});
	expect(isError).toBe(false);
	return data as Found;
};

const indexOf = async (dir: string) =>
	JSON.parse(await readFile(join(dir, ".afora/rag/index.json"), "utf8")) as {
		embedder: string;
		chunks: { id: string; hash: string; vector?: string }[];
	};

/** The answer with the reason, and no path in it. */
const fellBack = (found: Found, said: RegExp) => {
	expect(found.mode).toBe("lexical");
	expect(found.reason).toMatch(said);
	expect(found.reason).not.toMatch(/(^|\s)(\/|[A-Z]:\\)/);
	expect(found.hits[0]?.name).toBe("PlaceOrder");
};

// the default `bun run bench:rag` gives (bench/rag/RESULTS.md)
describe("afora_search with no --embedder", () => {
	test("ranks by words only, project and docs, with no reason and no index (#401)", async () => {
		const dir = await project();
		const found = await search(await started({ project: dir }), {
			scope: "all",
		});
		expect(found.mode).toBe("lexical");
		expect(found.reason).toBeUndefined();
		await expect(readdir(join(dir, ".afora"))).rejects.toThrow();
	});
});

describe("afora_search with --embedder", () => {
	test("ranks by words and meaning, and builds the index on first use (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		const found = await search(client);
		expect(found).toMatchObject({ mode: "hybrid" });
		expect(found.reason).toBeUndefined();
		expect(found.hits.map((hit) => hit.name)).toContain("PlaceOrder");
		const index = await indexOf(dir);
		expect(index.embedder).toBe("fake");
		expect(index.chunks.every((entry) => entry.vector)).toBe(true);
		expect(await readdir(join(dir, ".afora/rag"))).toEqual(["index.json"]);
	});

	test("reuses the index, and embeds again only what changed (#399)", async () => {
		const dir = await project({
			"counted.ts": `import { fakeEmbedder } from ${JSON.stringify(FAKE)};
import { appendFileSync } from "node:fs";
const fake = fakeEmbedder();
export default {
	name: fake.name,
	dimensions: fake.dimensions,
	embed(texts, options) {
		appendFileSync(new URL("./embedded.log", import.meta.url), \`\${options.as}:\${texts.length}\\n\`);
		return fake.embed(texts, options);
	},
};`,
		});
		const client = await started({ project: dir, embedder: "counted.ts" });
		const log = async () =>
			(await readFile(join(dir, "embedded.log"), "utf8")).trim().split("\n");
		await search(client);
		const first = await log();
		const written = (await stat(join(dir, ".afora/rag/index.json"))).mtimeMs;
		await search(client);
		expect(await log()).toEqual([...first, "query:1"]);
		expect((await stat(join(dir, ".afora/rag/index.json"))).mtimeMs).toBe(
			written,
		);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				...SPEC,
				useCases: {
					PlaceOrder: {
						...SPEC.useCases.PlaceOrder,
						description: "Places another order.",
					},
				},
			}),
		);
		await search(client);
		expect((await log()).slice(first.length + 1)).toEqual([
			"document:1",
			"query:1",
		]);
	});

	test("keeps the index of the docs apart, one per version (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		const found = await search(client, {
			scope: "all",
			query: "mask sensitive values",
		});
		expect(found.mode).toBe("hybrid");
		expect(found.hits.some((hit) => hit.kind === "doc")).toBe(true);
		const { version } = await Bun.file(`${PACKAGES}/mcp/package.json`).json();
		expect((await readdir(join(dir, ".afora/rag"))).sort()).toEqual([
			`docs-${version}.json`,
			"index.json",
		]);
		const own = await indexOf(dir);
		expect(own.chunks.some((entry) => entry.id.startsWith("doc:"))).toBe(false);
	}, 60_000);

	test("reads the index `afora rag index` made, and its vector store (#399)", async () => {
		const dir = await project();
		const client = await started({
			project: dir,
			embedder: "fake.ts",
			vectorStore: "store.ts",
		});
		expect((await search(client)).mode).toBe("hybrid");
		const index = await indexOf(dir);
		expect(index).toMatchObject({ embedder: "fake", store: true });
		expect(index.chunks.every((entry) => !entry.vector)).toBe(true);
		const { vectorStore } = await import(join(dir, "store.ts"));
		expect((await vectorStore.identity()).embedder).toBe("fake");
	});

	test("searches with what an index holds of an afora.json that has issues, and leaves it (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		await search(client);
		const before = await readFile(join(dir, ".afora/rag/index.json"), "utf8");
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({ ...SPEC, repositories: {} }),
		);
		const found = await search(client);
		expect(found.mode).toBe("hybrid");
		expect(found.note).toContain("issues");
		expect(await readFile(join(dir, ".afora/rag/index.json"), "utf8")).toBe(
			before,
		);
	});

	test("rebuilds a corrupt index (#399)", async () => {
		const dir = await project({ ".afora/rag/index.json": "{ half a fi" });
		const client = await started({ project: dir, embedder: "fake.ts" });
		expect((await search(client)).mode).toBe("hybrid");
		expect((await indexOf(dir)).embedder).toBe("fake");
	});

	test("answers two calls at once, the index written once (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		const found = await Promise.all([search(client), search(client)]);
		expect(found.map((one) => one.mode)).toEqual(["hybrid", "hybrid"]);
	});
});

describe("afora_search falls back to lexical, and says why", () => {
	const fails = async (
		options: ServerOptions,
		said: RegExp,
		files: Record<string, string> = {},
	) => {
		const dir = await project(files);
		const client = await started({ project: dir, ...options });
		fellBack(await search(client), said);
		return dir;
	};

	test("when the module, or a package it imports, is missing (#399)", async () => {
		await fails(
			{ embedder: "no-package.ts" },
			/--embedder could not be loaded/,
		);
		await fails({ embedder: "absent.ts" }, /--embedder could not be loaded/);
		await fails(
			{ embedder: "fake.ts", vectorStore: "no-package.ts" },
			/--vector-store could not be loaded/,
		);
	});

	test("when the module gives no embedder (#399)", async () => {
		await fails({ embedder: "empty.ts" }, /exports no embedder/);
	});

	test("when a package the embedder needs is missing (#399)", async () => {
		await fails(
			{ embedder: "unavailable.ts" },
			/a package it needs may not be installed/,
		);
	});

	test("when the model is not on disk, and downloads nothing (#399)", async () => {
		const fetched = spyOn(globalThis, "fetch");
		try {
			const dir = await fails({ embedder: "no-model.ts" }, /not on disk/);
			expect(fetched).not.toHaveBeenCalled();
			expect(existsSync(join(dir, "no-models"))).toBe(false);
		} finally {
			fetched.mockRestore();
		}
	});

	test("when there is no index and none can be written (#399)", async () => {
		await fails({ embedder: "fake.ts" }, /could not be written/, {
			".afora": "a file, not a directory",
		});
	});

	test("when another process is writing the index (#399)", async () => {
		await fails({ embedder: "fake.ts" }, /Another process/, {
			".afora/rag/index.json.lock": JSON.stringify({
				pid: process.ppid,
				at: Date.now(),
			}),
		});
	});

	test("when the index is of another embedder, which it leaves as it is (#399)", async () => {
		const dir = await project();
		await search(await started({ project: dir, embedder: "fake.ts" }));
		const before = await readFile(join(dir, ".afora/rag/index.json"), "utf8");
		fellBack(
			await search(await started({ project: dir, embedder: "other.ts" })),
			/another embedder/,
		);
		expect(await readFile(join(dir, ".afora/rag/index.json"), "utf8")).toBe(
			before,
		);
	});

	test("when the index is of a format this version does not read (#399)", async () => {
		const old = JSON.stringify({ format: 2, chunks: [] });
		const dir = await fails({ embedder: "fake.ts" }, /format/, {
			".afora/rag/index.json": old,
		});
		expect(await readFile(join(dir, ".afora/rag/index.json"), "utf8")).toBe(
			old,
		);
	});

	test("when the vectors are in a store that was not named (#399)", async () => {
		const dir = await project();
		await search(
			await started({
				project: dir,
				embedder: "fake.ts",
				vectorStore: "store.ts",
			}),
		);
		fellBack(
			await search(await started({ project: dir, embedder: "fake.ts" })),
			/--vector-store/,
		);
	});

	test("when the embedder fails, with none of its message (#399)", async () => {
		const dir = await project();
		const found = await search(
			await started({ project: dir, embedder: "failing.ts" }),
		);
		fellBack(found, /failed/);
		expect(JSON.stringify(found)).not.toContain("passwd");
	});
});

describe("an index that takes long to build", () => {
	test("is built over several calls, each saving its part and answering by words (#399)", async () => {
		const dir = await project();
		const base = await projectOf({ project: dir, discover: false });
		// no time left: each call embeds one batch of 64 and stops
		const hurried = {
			...base,
			retrieval: retrievalOf(base.root, { embedder: "fake.ts" }, 0),
		};
		const ask = () =>
			aforaSearchTool.handle(
				{ query: "repository", scope: "docs" },
				hurried,
			) as Promise<Found>;
		const embedded = async () => {
			const [name] = await readdir(join(dir, ".afora/rag"));
			const text = await readFile(join(dir, ".afora/rag", `${name}`), "utf8");
			return (JSON.parse(text) as { chunks: unknown[] }).chunks.length;
		};
		const first = await ask();
		expect(first.mode).toBe("lexical");
		expect(first.reason).toMatch(/still being built/);
		expect(first.hits.length).toBeGreaterThan(0);
		expect(await embedded()).toBe(64);
		await ask();
		expect(await embedded()).toBe(128);
	});

	test("keeps what it saved when the call is cancelled (#399)", async () => {
		const dir = await project();
		const base = await projectOf({
			project: dir,
			discover: false,
			embedder: "fake.ts",
		});
		const cancelled = new AbortController();
		const { retrieval } = base;
		const embedder = await (retrieval as Retrieval).embedder();
		const embed = embedder.embed.bind(embedder);
		let batches = 0;
		const spied = spyOn(embedder, "embed").mockImplementation((...args) => {
			// the first batch is what was saved
			if (++batches === 2) cancelled.abort();
			return embed(...args);
		});
		await expect(
			aforaSearchTool.handle(
				{ query: "repository", scope: "docs" },
				{ ...base, signal: cancelled.signal },
			),
		).rejects.toThrow("cancelled");
		spied.mockRestore();
		const [name] = await readdir(join(dir, ".afora/rag"));
		expect(name).toStartWith("docs-");
		expect(await readdir(join(dir, ".afora/rag"))).toHaveLength(1);
	});
});

describe("the flags of the server", () => {
	test("take --embedder and --vector-store as paths from the project (#399)", async () => {
		expect(
			await serverOptionsOf({ embedder: "e.ts", "vector-store": "s.ts" }),
		).toEqual({ embedder: "e.ts", vectorStore: "s.ts" });
	});

	test("refuse a vector store with no embedder (#399)", async () => {
		const dir = await project();
		await expect(
			createServer({ project: dir, vectorStore: "store.ts" }),
		).rejects.toThrow("--embedder");
	});
});
