import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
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
