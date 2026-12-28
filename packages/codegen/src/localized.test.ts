import { describe, expect, test } from "bun:test";
import {
	blueprintBuilderOf,
	blueprintOf,
	commandOf,
	outputOf,
	Std,
	useCaseOf,
} from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { generate, generateClient, type Spec, validateSpec } from "./index";

const spec = {
	version: 1,
	languages: { default: "pt", others: ["en", "es"], fallback: { es: ["en"] } },
	entities: {
		Post: {
			fields: {
				title: { localized: "text" },
				summary: { localized: "text", optional: true },
			},
		},
	},
	repositories: {
		Posts: {
			entity: "Post",
			actions: ["create", "findById", "findMany", "update"],
			provider: "inMemory",
			indexes: { byTitle: { where: [], orderBy: "title.pt" } },
		},
	},
	useCases: {
		GetPost: {
			route: { method: "get", path: "/posts/{id}" },
			input: { fields: { id: "id" } },
			response: { fields: { post: "Post" } },
			implementation: { import: "./get-post#GetPost" },
		},
	},
} as unknown as Spec;

const codes = (value: unknown) =>
	validateSpec(value).map(({ code, path }) => `${code} ${path.join(".")}`);

const change = (patch: object) => ({ ...(spec as object), ...patch });
const titled = (title: unknown, extra: object = {}) =>
	change({
		entities: { Post: { fields: { title, ...extra } } },
		repositories: {},
		useCases: {},
	});

describe("localized fields in afora.json", () => {
	test("needs the top-level languages (#677)", () => {
		const { languages: _, ...rest } = titled({ localized: "text" }) as {
			languages: unknown;
		};
		expect(codes(rest)).toEqual([
			"invalid_localized entities.Post.fields.title",
		]);
	});

	test("refuses languages that localizedPluginOf refuses (#677)", () => {
		for (const languages of [
			{ default: "PT", others: [] },
			{ default: "pt", others: ["pt"] },
			{ default: "pt", others: ["en"], fallback: { en: ["fr"] } },
			{ default: "pt" },
		]) {
			const found = codes(change({ languages }));
			expect(found).toContain("invalid_languages languages");
		}
	});

	test("refuses what one value per language cannot be (#677)", () => {
		for (const localized of ["slug", "Post", "text?", "text[]"]) {
			expect(codes(titled({ localized })).length).toBeGreaterThan(0);
		}
	});

	test("generates the plugin once and uses it where a field is localized (#677)", () => {
		const files = generate(spec);
		const read = (name: string) =>
			files.find(({ path }) => path.endsWith(name))?.contents ?? "";
		expect(read("localized.ts")).toContain("localizedPluginOf(");
		expect(read("entities.ts")).toContain("localizedBlueprintOf((ctx) => ({");
		expect(read("entities.ts")).toContain("ctx.localizedOf(ctx.text)");
		expect(
			files.filter(({ contents }) => contents.includes("localizedPluginOf(")),
		).toHaveLength(1);
	});

	test("a spec without languages generates no module of them (#677)", () => {
		const plain = titled("text") as Record<string, unknown>;
		delete plain.languages;
		expect(
			generate(plain as never).some(({ path }) =>
				path.endsWith("localized.ts"),
			),
		).toBe(false);
	});

	test("writes the client of a localized response (#677)", () => {
		const { files } = generateClient(spec);
		const contracts = files.find(({ path }) =>
			path.endsWith("contracts.ts"),
		)?.contents;
		expect(contracts).toContain("ctx.localizedOf(ctx.text)");
		expect(contracts).toContain("@afora/core/experimental");
	});
});

describe("the served contracts of a localized field", () => {
	const Text = blueprintBuilderOf(
		Std,
		localizedPluginOf({
			default: "pt",
			others: ["en"],
		}),
	);
	class GetPost extends useCaseOf({
		name: "GetPost",
		blueprint: blueprintOf(() => ({})),
		response: Text((ctx) => ({
			title: ctx.localizedOf(ctx.text),
			summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
		})),
		route: { method: "get", path: "/post" },
	}) {
		override async execute(): Promise<never> {
			throw new Error("not called");
		}
	}

	test("are a spec a client is written from (#677)", () => {
		const output = outputOf({
			name: "Api",
			commands: [commandOf({ name: "Api", useCases: { get: GetPost } })],
		});
		const document = contractsDocumentOf(output.operations, { contracts: {} });
		expect(document.languages).toEqual({ default: "pt", others: ["en"] });
		expect(validateSpec(document)).toEqual([]);
		const { files } = generateClient(document as never);
		const contracts = files.find(({ path }) =>
			path.endsWith("contracts.ts"),
		)?.contents;
		expect(contracts).toContain("ctx.localizedOf(ctx.text)");
		expect(contracts).toContain("optionalOf(ctx.localizedOf(ctx.text))");
	});
});
