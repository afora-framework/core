import { beforeAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tools } from "../src";
import { docsLibrary } from "../src/docs";
import { renderResult, textResult } from "../src/text-result";
import recorded from "./fixtures/results-27.1.json";
import { connect, dataOf, makeProject, removeProject } from "./project";
import { type Answer, answers, fieldsOf } from "./results";

/** The fields of each answer of 27.1, recorded from it by the same calls. */
const FIELDS = Object.values(recorded as Record<string, string[]>);

let given: Answer[] = [];
beforeAll(async () => {
	given = await answers();
}, 60_000);

const isPage = (answer: Answer) => answer.text.startsWith("---\n");

describe("compact results (#464)", () => {
	test("the calls cover every tool, and none fails (#464)", () => {
		expect([...new Set(given.map((answer) => answer.tool))].sort()).toEqual(
			tools.map((tool) => tool.name).sort(),
		);
		expect(given.filter((answer) => answer.isError)).toEqual([]);
		// The last three calls are of tools 27.1 did not have (#467, #273, #399).
		expect(FIELDS).toHaveLength(given.length - 3);
	});

	test("no tool result holds a newline outside string values, a page aside (#464)", () => {
		// In JSON a newline inside a string is escaped, so any is indentation.
		const json = given.filter((answer) => !isPage(answer));
		expect(json.filter((answer) => answer.text.includes("\n"))).toEqual([]);
		for (const answer of json) JSON.parse(answer.text);
		expect(given.filter(isPage).map((answer) => answer.tool)).toEqual([
			"afora_docs",
		]);
	});

	for (const { name } of tools) {
		test(`${name} loses no field it carries in 27.1 (#464)`, () => {
			for (const [index, answer] of given.entries()) {
				if (answer.tool !== name) continue;
				const now = new Set(fieldsOf(dataOf(answer.text)));
				const lost = (FIELDS[index] ?? []).filter((field) => !now.has(field));
				expect({ call: answer.call, lost }).toEqual({
					call: answer.call,
					lost: [],
				});
			}
		});
	}

	test("the JSON resources are compact, the guide is Markdown (#464)", async () => {
		const dir = await makeProject();
		const client = await connect({ project: dir, discover: false });
		try {
			const { resources } = await client.client.listResources();
			for (const { uri, mimeType } of resources) {
				const { contents } = await client.client.readResource({ uri });
				const { text } = contents[0] as { text: string };
				if (mimeType !== "application/json") continue;
				expect(text).not.toContain("\n");
				expect(Object.keys(JSON.parse(text)).length).toBeGreaterThan(0);
			}
		} finally {
			await client.close();
			await removeProject(dir);
		}
	});
});

describe("a page of the documentation as Markdown (#464)", () => {
	test("every shipped page gives back its name, title, section, type and text (#464)", async () => {
		const afora_docs = tools.find((tool) => tool.name === "afora_docs");
		const { pages } = docsLibrary();
		expect(pages.length).toBeGreaterThan(10);
		for (const { name, title, section, type, source } of pages) {
			const result = await afora_docs?.handle({ name }, undefined as never);
			// The handler of `tools` gives the object it gave in 27.1.
			const page = {
				name,
				title,
				section,
				type,
				text: await readFile(
					join(resolve(import.meta.dir, "../../.."), source),
					"utf8",
				),
			};
			expect({ ...(result as object) }).toEqual(page);
			expect(dataOf(renderResult(result))).toEqual(page);
		}
	});

	test("a value that is not plain words is quoted, and the text is unchanged (#464)", () => {
		const fields = {
			name: "a/b",
			title: 'Use: "x"\nand #y',
			section: "true",
			type: "",
		};
		const text = "---\nown: front matter\n---\n\n# Title\n";
		const rendered = renderResult(textResult({ ...fields, text }));
		expect(rendered).toStartWith(
			'---\nname: a/b\ntitle: "Use: \\"x\\"\\nand #y"\nsection: "true"\ntype: ""\n---\n',
		);
		expect(dataOf(rendered)).toEqual({ ...fields, text });
	});
});
