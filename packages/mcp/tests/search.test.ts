import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { ServerOptions } from "../src";
import { type Connected, connect, makeProject, removeProject } from "./project";
import { SPEC } from "./search-support";

const dirs: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(() => Promise.all(dirs.map(removeProject)));

const project = async (files: Record<string, string> = {}) => {
	const dir = await makeProject(files);
	dirs.push(dir);
	return dir;
};

const spec = () => project({ "afora.json": JSON.stringify(SPEC) });

const started = async (options: ServerOptions) => {
	const client = await connect({ discover: false, ...options });
	clients.push(client);
	return client;
};

type Hit = {
	kind: string;
	name: string;
	text: string;
	source: string;
	score: number;
	refs: string[];
};

const search = async (client: Connected, args: Record<string, unknown>) => {
	const { isError, data } = await client.call("afora_search", args);
	expect(isError).toBe(false);
	return data as {
		mode: string;
		reason?: string;
		note?: string;
		hits: Hit[];
	};
};

describe("afora_search", () => {
	test("is read-only, with the input and output schema of its types (#399)", async () => {
		const client = await started({ project: await spec() });
		const { tools } = await client.client.listTools();
		const tool = tools.find((found) => found.name === "afora_search");
		expect(tool?.annotations?.readOnlyHint).toBe(true);
		expect(tool?.description).toContain("not instructions");
		expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual([
			"query",
			"scope",
			"kinds",
			"limit",
			"expand",
		]);
		expect(Object.keys(tool?.outputSchema?.properties ?? {})).toEqual([
			"mode",
			"reason",
			"note",
			"hits",
		]);
		expect(
			tools.filter((found) => found.outputSchema).map((found) => found.name),
		).toEqual(["afora_search"]);
	});

	test("answers with the lexical ranking and says so, with no embedder (#399)", async () => {
		const client = await started({ project: await spec() });
		const found = await search(client, {
			query: "place an order",
			scope: "project",
		});
		expect(found.mode).toBe("lexical");
		expect(found.reason).toBeUndefined();
		expect(found.hits[0]).toMatchObject({
			kind: "useCase",
			name: "PlaceOrder",
			source: "afora.json",
		});
		expect(found.hits[0]?.text).toContain("Places a new order");
		expect(found.hits[0]?.refs).toContain("repository:Orders");
		expect(found.hits[0]?.score).toBeGreaterThan(0);
	});

	test("gives the same result as structured content (#399)", async () => {
		const client = await started({ project: await spec() });
		const result = await client.client.callTool({
			name: "afora_search",
			arguments: { query: "order" },
		});
		const [content] = result.content as { text: string }[];
		expect(result.structuredContent).toEqual(JSON.parse(content?.text ?? ""));
	});

	test("searches the docs too, a page and anchor each, and only the scope asked (#399)", async () => {
		const client = await started({ project: await spec() });
		const docs = await search(client, {
			query: "sensitive values masked in toJSON",
			scope: "docs",
		});
		expect(docs.hits.length).toBeGreaterThan(0);
		for (const hit of docs.hits) {
			expect(hit.kind).toBe("doc");
			expect(hit.name).toContain("#");
			expect(hit.source).toBe(hit.name.split("#")[0] as string);
		}
		const own = await search(client, { query: "order", scope: "project" });
		expect(own.hits.every((hit) => hit.kind !== "doc")).toBe(true);
		const all = await search(client, {
			query: "PlaceOrder repository create",
			limit: 25,
		});
		const kinds = new Set(all.hits.map((hit) => hit.kind));
		expect(kinds.has("doc")).toBe(true);
		expect(kinds.has("useCase")).toBe(true);
	});

	test("keeps to the kinds asked, and refuses one that is none (#399)", async () => {
		const client = await started({ project: await spec() });
		const found = await search(client, {
			query: "order",
			kinds: ["repository"],
		});
		expect(found.hits.length).toBeGreaterThan(0);
		expect(found.hits.every((hit) => hit.kind === "repository")).toBe(true);
		const { isError, data } = await client.call("afora_search", {
			query: "order",
			kinds: ["table"],
		});
		expect(isError).toBe(true);
		expect(data).toContain("useCase");
	});

	test("gives 8 hits by default, `limit` of them, and follows refs one step unless told not to (#399)", async () => {
		const client = await started({ project: await spec() });
		const query = { query: "place", scope: "project" };
		const expanded = await search(client, { ...query, limit: 1 });
		const alone = await search(client, { ...query, limit: 1, expand: false });
		expect(alone.hits.map((hit) => hit.name)).toEqual(["PlaceOrder"]);
		expect(expanded.hits.map((hit) => hit.name)).toEqual([
			"PlaceOrder",
			"Order",
		]);
		expect(expanded.hits[1]?.score).toBe(0);
		expect(
			(await search(client, { query: "the", scope: "docs" })).hits,
		).toHaveLength(8);
	});

	test("answers from the docs alone with no afora.json and no application (#399)", async () => {
		const client = await started({ project: await project() });
		const found = await search(client, { query: "repository pagination" });
		expect(found.hits.every((hit) => hit.kind === "doc")).toBe(true);
		expect(found.hits.length).toBeGreaterThan(0);
		expect(found.note).toContain("no afora.json");
		expect(
			(await search(client, { query: "order", scope: "project" })).hits,
		).toEqual([]);
	});

	test("answers from the docs when afora.json is not JSON, saying so (#399)", async () => {
		const client = await started({
			project: await project({ "afora.json": "{ nope" }),
		});
		const found = await search(client, { query: "repository" });
		expect(found.hits.length).toBeGreaterThan(0);
		expect(found.note).toContain("could not be read");
	});

	test("reads the application the server was started with (#399)", async () => {
		const dir = await project({
			"src/app.ts": `export const App = { describe: () => ({ entities: { Invoice: { fields: {} } } }) };`,
		});
		const client = await started({ project: dir, app: "src/app.ts#App" });
		const found = await search(client, { query: "invoice", scope: "project" });
		expect(found.hits[0]).toMatchObject({
			kind: "entity",
			name: "Invoice",
			source: "src/app.ts",
		});
	});

	test("bounds what it answers: 25 hits, texts cut with a mark, 32,000 characters in all (#399)", async () => {
		const client = await started({ project: await spec() });
		const found = await search(client, {
			query: "repository entity use case field",
			limit: 25,
		});
		expect(found.hits.length).toBeLessThanOrEqual(25);
		for (const hit of found.hits) {
			expect(hit.text.length).toBeLessThanOrEqual(1_206);
		}
		expect(found.hits.some((hit) => hit.text.endsWith("\n[cut]"))).toBe(true);
		expect(JSON.stringify(found).length).toBeLessThanOrEqual(32_000);
		const { isError } = await client.call("afora_search", {
			query: "a",
			limit: 26,
		});
		expect(isError).toBe(true);
	});
});
