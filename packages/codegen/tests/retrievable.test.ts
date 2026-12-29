// biome-ignore-all lint/suspicious/noExplicitAny: specs written wrong on purpose, and what a generated app answers
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import { outputOf } from "../../../src";
import { operationToolsOf } from "../../../src/experimental";
import { formulas, services } from "../../rag/src/domain";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const ENTRY = resolve(import.meta.dir, "../../rag/src/domain.ts");

const catalog = {
	formulas: formulas.map((entry) => ({ ...entry, module: ENTRY })),
	services: services.map((service) => ({ ...service, module: ENTRY })),
};

const spec = {
	version: 1,
	name: "articles",
	output: { dir: "src/domain" },
	provider: "inMemory",
	delivery: {},
	services: {
		embedder: { import: "../services.ts#embedder" },
		vectorStore: { import: "../services.ts#vectorStore" },
		retrieval: { use: "retrievalSearch" },
	},
	entities: {
		Article: {
			fields: { title: "text", body: "text", status: "text" },
			change: ["title", "body", "status"],
			formulas: [
				{ use: "retrievable", text: ["title", "body"], filters: ["status"] },
			],
		},
	},
	repositories: {
		Articles: {
			entity: "Article",
			actions: ["create", "findById", "findCursor", "update", "delete"],
		},
		// it only reads, so the command that searches needs no transaction
		Readers: { entity: "Article", actions: ["findById"] },
	},
	useCases: {
		SearchArticles: {
			generic: "retrieve",
			repository: "Readers",
			access: { public: true },
		},
	},
	commands: {
		Content: {
			transaction: true,
			resources: {
				Articles: {
					path: "/articles",
					actions: ["create", "update", "delete"],
					access: {
						create: { public: true },
						update: { public: true },
						delete: { public: true },
						rebuild: { scopes: ["admin"] },
					},
				},
			},
		},
		Search: { useCases: { articles: "SearchArticles" } },
	},
} as unknown as Spec;

const SERVICES = `import { inMemoryVectorStore } from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const store = inMemoryVectorStore();
export const embedder = () => fakeEmbedder();
export const vectorStore = () => store;
`;

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

test("`retrievable` and `retrieve` in afora.json: checked, generated, run and extracted back (#402)", async () => {
	expect(validateSpec(spec, {}, catalog)).toEqual([]);
	expect(Value.Check(specSchema, spec)).toBe(true);

	const dir = await makeProject([
		...generate(spec, {}, catalog),
		{ path: "src/services.ts", contents: SERVICES } as never,
	]);
	projects.push(dir);
	const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	expect(tsc.output).toBe("");

	const { App } = await import(join(dir, "src/domain/index.ts"));
	await App.commands.Content.run("create", {
		title: "Refunds",
		body: "How a refund works",
		status: "live",
	});
	await App.deliveries?.drain();
	const found = await App.commands.Search.run("articles", { query: "refunds" });
	expect(found.items[0].entity.title).toBe("Refunds");

	const extracted = extractSpec(App, {
		...catalog,
		imports: {
			"services.embedder": "../services.ts#embedder",
			"services.vectorStore": "../services.ts#vectorStore",
		},
	} as never);
	const given = normalizeSpec(spec);
	const back = normalizeSpec(extracted);
	expect(back.entities).toEqual(given.entities as never);
	expect(back.useCases?.SearchArticles).toEqual(
		given.useCases?.SearchArticles as never,
	);
	expect(back.services).toEqual(given.services as never);
}, 60_000);

test.each([
	["no access", { access: undefined }, "invalid_access"],
	["owner: true", { options: { owner: true } }, "invalid_generic_option"],
	[
		"another owner option",
		{ access: { context: { id: "subject" } } },
		"invalid_access",
	],
])("`retrieve` with %s is an issue (#402)", (_, change, code) => {
	const wrong = structuredClone(spec) as any;
	Object.assign(wrong.useCases.SearchArticles, change);
	wrong.useCases.SearchArticles = JSON.parse(
		JSON.stringify(wrong.useCases.SearchArticles),
	);
	expect(validateSpec(wrong, {}, catalog).map((found) => found.code)).toContain(
		code,
	);
});

test("`retrieve` over an entity without `retrievable` is an issue with the line to add (#402)", () => {
	const wrong = structuredClone(spec) as any;
	wrong.entities.Note = { fields: { title: "text" } };
	wrong.repositories.Notes = { entity: "Note", actions: ["findById"] };
	wrong.useCases.SearchArticles.repository = "Notes";
	const [found] = validateSpec(wrong, {}, catalog);
	expect(found?.message).toContain('"use": "retrievable"');
});

test("a filter with a name the index keeps is an issue (#403)", () => {
	const wrong = structuredClone(spec) as any;
	wrong.entities.Article.fields.row = "text";
	wrong.entities.Article.formulas[0].filters = ["row"];
	const [found] = validateSpec(wrong, {}, catalog);
	expect(found?.code).toBe("invalid_formula_option");
	expect(found?.message).toContain('"row"');
});

test("the message of a sensitive key asks for no option the formula refuses (#403)", () => {
	const wrong = structuredClone(spec) as any;
	wrong.entities.Article.fields.secret = "password";
	wrong.entities.Article.formulas[0].text = ["title", "secret"];
	const messages = validateSpec(wrong, {}, catalog)
		.map(({ message }) => message)
		.join("\n");
	expect(messages).toContain("secret");
	expect(messages).not.toContain("sensitive: {");
});

test.each([
	["an unknown key", ["title", "summary"]],
	["a sensitive key", ["title", "secret"]],
])("`retrievable` over %s is an issue that names it (#402)", (_, text) => {
	const wrong = structuredClone(spec) as unknown as {
		entities: { Article: { fields: object; formulas: object[] } };
	};
	wrong.entities.Article.fields = {
		...wrong.entities.Article.fields,
		secret: "password",
	};
	wrong.entities.Article.formulas = [{ use: "retrievable", text }];
	const issues = validateSpec(wrong as unknown as Spec, {}, catalog);
	expect(issues.map(({ message }) => message).join("\n")).toContain(
		text[1] as string,
	);
});

test("the afora.json block of docs/rag.md is valid and indexes what is written (#402)", async () => {
	const page = readFileSync(
		resolve(import.meta.dir, "../../../docs/rag.md"),
		"utf8",
	);
	const section = page.slice(page.indexOf("### In `afora.json`"));
	const block = /```json\n([\s\S]*?)```/.exec(section)?.[1] as string;
	const written = {
		version: 1,
		name: "docs",
		output: { dir: "src/domain" },
		provider: "inMemory",
		...JSON.parse(block),
	} as Spec;
	expect(validateSpec(written, {}, catalog)).toEqual([]);
	const dir = await makeProject([
		...generate(written, {}, catalog),
		{ path: "src/services.ts", contents: SERVICES } as never,
	]);
	projects.push(dir);
	const { App } = await import(join(dir, "src/domain/index.ts"));
	await App.commands.Content.run("create", {
		title: "Refunds",
		body: "How a refund works",
		status: "live",
	});
	await App.deliveries.drain();
	const { call } = operationToolsOf(
		outputOf({ name: "Api", commands: [App.commands.Search] }).operations,
	);
	const found: any = await call("search_articles", { query: "refunds" }, {
		principal: { subject: "ana", scopes: ["articles:read"] },
	} as never);
	expect(found.value.items).toHaveLength(1);
}, 60_000);

test("with ownable, a spec takes a formula of a package only when its data says carriesOwner (#655)", () => {
	const owned = structuredClone(spec) as any;
	owned.entities.Article.formulas.unshift("ownable");
	// the caller creates and reads nothing the entity does not give
	const said = (given: typeof catalog) =>
		validateSpec(owned, {}, given).map((found) => found.message);
	expect(said(catalog).join("\n")).not.toContain("cannot hold to the owner");
	const silent = {
		...catalog,
		formulas: catalog.formulas.map(({ carriesOwner, ...entry }) => entry),
	};
	expect(said(silent).join("\n")).toContain("cannot hold to the owner");
});
