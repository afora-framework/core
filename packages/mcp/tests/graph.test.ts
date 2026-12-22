import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { catalog, sliceOf, specGraphOf } from "@afora/codegen";
import { docsLibrary } from "../src/docs";
import { cardReferences, graphOf } from "../src/graph";
import { CATALOG, ROOT } from "./cards-support";
import { type Connected, connect, makeProject, removeProject } from "./project";

const cards = docsLibrary()
	.cards()
	.entries.map(({ item }) => item);
/** The catalog with what the packages the cards use add to it. */
const sections = {
	...catalog(),
	stages: [...catalog().stages, ...CATALOG.stages],
	providers: [{ name: "inMemory" }, ...CATALOG.providers],
};

describe("graphOf", () => {
	const graph = graphOf(sections, cards);

	test("a card links only to nodes that exist (#475)", () => {
		const dangling = cards.flatMap((card) =>
			cardReferences(card)
				.filter((id) => !graph.has(id))
				.map((id) => `${card.id} -> ${id}`),
		);
		expect(dangling).toEqual([]);
		// Every card takes something of the catalog, or says nothing of it.
		expect(
			cards.filter((card) => cardReferences(card).length > 0).length,
		).toBeGreaterThan(cards.length / 2);
	});

	test("each Std property, plugin and repository rule is a node (#475)", () => {
		for (const { name } of catalog().properties) {
			expect(graph.has(`catalog:properties.${name}`)).toBe(true);
		}
		for (const { name } of catalog().recordPlugins) {
			expect(graph.has(`catalog:recordPlugins.${name}`)).toBe(true);
		}
		for (const { action } of catalog().repositoryActions) {
			expect(graph.has(`catalog:repositoryActions.${action}`)).toBe(true);
		}
	});

	test("an entry links back to each card that takes it, and every edge is to a node (#475)", () => {
		for (const node of graph.values()) {
			for (const id of node.references) {
				expect(graph.has(id)).toBe(true);
				if (node.kind === "card") {
					expect(graph.get(id)?.references).toContain(node.id);
				}
			}
		}
	});

	test("a node of the spec links to the entries it takes (#475)", () => {
		const spec = specGraphOf({
			version: 1,
			entities: { User: { fields: { email: "email" } } },
		});
		const whole = graphOf(sections, cards, spec);
		expect(sliceOf(whole, "User").nodes.map(({ id }) => id)).toEqual([
			"User",
			"catalog:properties.email",
		]);
	});
});

describe("afora_catalog with about", () => {
	let opened: { dir: string; client: Connected } | undefined;
	const call = async (args: Record<string, unknown>) => {
		if (!opened) {
			const dir = await makeProject();
			opened = { dir, client: await connect({ project: dir }) };
		}
		return opened.client.call("afora_catalog", args);
	};
	afterAll(async () => {
		await opened?.client.close();
		if (opened) await removeProject(opened.dir);
	});

	test("gives one entry and its cards, not a section (#475)", async () => {
		const { data } = await call({ about: "authenticatable" });
		expect(data.section).toBe("recordPlugins");
		expect(data.entry).toEqual(
			catalog().recordPlugins.find(({ name }) => name === "authenticatable"),
		);
		expect(data.cards.length).toBeGreaterThan(0);
		for (const card of data.cards) {
			expect(Object.keys(card)).toEqual(["id", "page", "rule"]);
			expect(cards.map(({ id }) => id)).toContain(card.id);
		}
		expect(JSON.stringify(data).length / 4).toBeLessThan(400);
	});

	test("a name of two sections gives the other, which its section names (#475)", async () => {
		const { data } = await call({ about: "restore" });
		expect(data.section).toBe("repositoryActions");
		expect(data.also).toEqual(["useCases.restore"]);
		const other = await call({ about: "useCases.restore" });
		expect(other.data.section).toBe("useCases");
		expect(other.data.also).toBeUndefined();
	});

	test("an unknown name is an error with a suggestion (#475)", async () => {
		const { isError, data } = await call({ about: "emial" });
		expect(isError).toBe(true);
		expect(data).toMatch(/Did you mean .*"email"/);
		const none = await call({ about: "zebra" });
		expect(none.isError).toBe(true);
		expect(none.data).toContain("lists the names");
	});

	test("an action of a key, and a name that is taken, are found; an error points to name (#468)", async () => {
		for (const about of ["findByEmail", "repositoryActions.findByEmail"]) {
			const { data } = await call({ about });
			expect(data).toMatchObject({
				about: "findBy<Key>",
				section: "repositoryActions",
			});
		}
		expect((await call({ about: "findManyByAuthorId" })).data.about).toBe(
			"findManyBy<Key>",
		);
		for (const about of ["reservedRecordKeys.set", "set"]) {
			const { isError, data } = await call({ about });
			expect(isError).toBe(false);
			expect(data).toMatchObject({
				about: "set",
				section: "reservedRecordKeys",
			});
			expect(data.note).toContain("taken");
		}
		for (const about of ["emial", "zzzzzz"]) {
			const { isError, data } = await call({ about });
			expect(isError).toBe(true);
			expect(data).toContain("afora_catalog({ name })");
		}
	});

	test("goes alone, and must be a name (#475)", async () => {
		for (const args of [
			{ about: "email", section: "properties" },
			{ about: "email", name: "email" },
			{ about: "" },
			{ about: 1 },
		]) {
			expect((await call(args)).isError).toBe(true);
		}
	});
});

test("building the graph needs no Node API (#475)", async () => {
	for (const entry of [
		"packages/codegen/src/spec-graph.ts",
		"packages/mcp/src/graph.ts",
	]) {
		const built = await Bun.build({
			entrypoints: [join(ROOT, entry)],
			target: "browser",
			external: ["@afora/*", "typebox", "typebox/*"],
		});
		const text = await (built.outputs[0] as Blob).text();
		expect(text).not.toMatch(/from\s*"(?:node:|fs|path)/);
	}
});
