import { afterAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { OTHER_ERRORS } from "../src/try";
import { makeProject, removeProject, run } from "./project";

// #675: `parts` of a use case in afora.json.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: a spec that each case changes
type Any = any;

const spec: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	blueprints: { Delta: { fields: { text: "string" } } },
	useCases: {
		Tell: {
			input: { fields: { mode: "string?" } },
			response: { fields: { total: "integer" } },
			parts: "Delta",
			route: { method: "post", path: "/tell" },
			access: { public: true },
			implementation: { import: "../tell#Tell" },
		},
		Count: {
			input: { fields: {} },
			response: { fields: { total: "integer" } },
			parts: { fields: { at: "integer" } },
			route: { method: "post", path: "/count" },
			access: { public: true },
			implementation: { import: "../count#Count" },
		},
		Sum: {
			input: { fields: {} },
			response: { fields: { total: "integer" } },
			dependencies: { tell: "Tell" },
			implementation: { steps: [{ return: { total: 1 } }] },
		},
	},
	commands: { Chat: { useCases: { tell: "Tell", count: "Count" } } },
	outputs: {
		Api: {
			commands: ["Chat"],
			pipe: [
				{ sink: "openapi", options: { info: { title: "t", version: "1" } } },
			],
		},
	},
};

const tell = `import { TellBase } from "./domain/tell.use-case";
export class Tell extends TellBase {
	override async *execute() {
		yield { text: "a" };
		return { total: 1 };
	}
}
`;
const count = `import { CountBase } from "./domain/count.use-case";
export class Count extends CountBase {
	override async *execute() {
		yield { at: 1 };
		return { total: 1 };
	}
}
`;

const issuesOf = (change: (spec: Any) => void) => {
	const changed = structuredClone(spec);
	change(changed);
	return validateSpec(changed).map(
		({ path, message }) => `${path.join(".")}: ${message}`,
	);
};

describe("parts in afora.json", () => {
	test("the example of docs/parts.md generates, type checks and answers in parts (#675)", async () => {
		const page = await readFile(
			join(import.meta.dir, "../../../docs/parts.md"),
			"utf8",
		);
		const section = page.slice(page.indexOf("## In afora.json"));
		const block = (language: string) =>
			section.split(`\`\`\`${language}\n`)[1]?.split("\n```")[0] ?? "";
		const example = JSON.parse(block("json afora")) as Spec;
		// The stage as the `afora` field of its package states it.
		const { afora } = await Bun.file(
			join(import.meta.dir, "../../hono/package.json"),
		).json();
		// Its source, since the scratch project installs no package.
		const module = join(import.meta.dir, "../../hono/src/index.ts");
		const catalog = { stages: [{ ...afora.stages[0], module }] };
		expect(validateSpec(example, {}, catalog)).toEqual([]);
		const dir = await makeProject(generate(example, {}, catalog), {
			"src/speaker.ts": block("ts"),
		});
		projects.push(dir);
		await run(dir, "bun", "check");
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const response = await App.outputs.Api.build().request("/speak", {
			method: "POST",
			headers: {
				accept: "text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({ question: "one two" }),
		});
		expect(await response.text()).toBe(
			'event: part\ndata: {"text":"one"}\n\nevent: part\ndata: {"text":"two"}\n\nevent: result\ndata: {"words":2}\n\n',
		);
	}, 60_000);

	test("is in the schema, generated, described and extracted back unchanged (#675)", async () => {
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec), {
			"src/tell.ts": tell,
			"src/count.ts": count,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { useCases } = App.describe();
		expect(Object.keys(useCases.Tell.parts)).toEqual(["text"]);
		expect(Object.keys(useCases.Count.parts)).toEqual(["at"]);
		expect(useCases.Sum.parts).toBeUndefined();
		const extracted = extractSpec(App, {
			imports: {
				"useCases.Tell": "../tell#Tell",
				"useCases.Count": "../count#Count",
			},
		});
		expect(normalizeSpec(extracted).useCases).toEqual(
			normalizeSpec(spec).useCases,
		);
		await run(dir, "bun", "check");
	}, 60_000);

	test("a contract is written with them, by name or in place (#675)", async () => {
		const contracts = structuredClone(spec) as Any;
		delete contracts.useCases.Sum;
		delete contracts.commands;
		delete contracts.outputs;
		for (const useCase of Object.values<Any>(contracts.useCases)) {
			delete useCase.implementation;
			delete useCase.access;
		}
		expect(validateSpec(contracts)).toEqual([]);
		for (const files of [
			generate(contracts),
			generateClient(contracts).files,
		]) {
			const all = files.map(({ contents }) => contents).join("\n");
			expect(all).toContain("parts: Delta");
			expect(all).toContain("parts: blueprintOf(");
		}
		const dir = await makeProject(generateClient(contracts).files, {
			"src/use.ts":
				'import { client } from "./client/client";\nexport const read = async (options: Parameters<typeof client>[0]) => {\n\tfor await (const { text } of client(options).Tell.parts({})) return text satisfies string;\n};\n',
		});
		projects.push(dir);
		await run(dir, "bun", "check");
	}, 60_000);

	test("what the declaration refuses is an issue (#675)", () => {
		const cases: [(tell: Any) => void, string][] = [
			[(tell) => (tell.parts = "Nope"), "not a declared blueprint"],
			[(tell) => (tell.parts = "Delta[]"), "not a declared blueprint"],
			[(tell) => (tell.parts = 1), "name of a blueprint"],
			[
				(tell) => (tell.implementation = { steps: [{ return: { total: 1 } }] }),
				"steps yield nothing",
			],
			[(tell) => (tell.idempotent = true), "cannot be idempotent"],
			[
				(tell) => {
					tell.route.method = "get";
					tell.live = { topics: ["a"] };
				},
				"cannot be live",
			],
			[
				(tell) => (tell.route.setCookie = { total: { name: "t" } }),
				"cannot set cookies",
			],
		];
		for (const [change, text] of cases) {
			const found = issuesOf(({ useCases }) => change(useCases.Tell));
			expect(found.filter((one) => one.includes(text))).toEqual([
				expect.stringMatching(/^useCases\.Tell\.(parts|route)/),
			]);
		}
	});

	test("a standard use case takes no parts (#675)", () => {
		const found = issuesOf((changed) => {
			changed.useCases.Health = { generic: "health", parts: "Delta" };
		});
		expect(found.join("\n")).toContain('"parts" is not valid');
	});

	test("a transaction cannot hold them, directly or through a dependency (#675)", () => {
		const direct = issuesOf(({ commands }) => {
			commands.Chat.transaction = true;
		});
		expect(direct.join("\n")).toContain(
			'commands.Chat.useCases.tell: "Tell" answers in parts',
		);
		const through = issuesOf(({ commands }) => {
			commands.Desk = { transaction: true, useCases: { sum: "Sum" } };
		});
		expect(through.join("\n")).toContain(
			'commands.Desk.useCases.sum: "Tell" answers in parts',
		);
	});

	test("the errors of a call are names a catch may hold (#675)", () => {
		expect(OTHER_ERRORS).toContain("InvalidUseCasePart");
	});

	test("a spec without parts generates what it did (#675)", async () => {
		const plain = structuredClone(spec) as Any;
		for (const useCase of Object.values<Any>(plain.useCases))
			delete useCase.parts;
		const all = generate(plain)
			.map(({ contents }) => contents)
			.join("\n");
		expect(all).not.toContain("parts:");
	});

	test("the schema file has them (#675)", async () => {
		const schema = await readFile(
			join(import.meta.dir, "../afora.schema.json"),
			"utf8",
		);
		expect(schema).toContain('"parts"');
		expect(schema).toContain("What each part of an answer given in parts");
	});
});

describe("served contracts with parts", () => {
	const document = (parts: unknown) => ({
		version: 1,
		blueprints: { Delta: { fields: { text: "string" } } },
		useCases: {
			Tell: {
				input: { fields: {} },
				response: { fields: { total: "integer" } },
				parts,
				route: { method: "post", path: "/tell" },
			},
		},
	});

	test.each([
		["by name", "Delta"],
		["in place", { fields: { text: "string" } }],
	])("is accepted by the client, %s (#675)", (_, parts) => {
		const { files } = generateClient(document(parts) as never);
		expect(files.map(({ contents }) => contents).join()).toContain("parts:");
	});
});
