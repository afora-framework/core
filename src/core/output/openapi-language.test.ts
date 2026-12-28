import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpOptions } from "../../adapters";
import {
	commandOf,
	listOf,
	openapi,
	outputOf,
	blueprintOf as plain,
	useCaseOf,
} from "../../index";
import { Std } from "../../std/blueprint-plugin";
import { entityOf } from "../../std/entity";
import { localizedPluginOf } from "../../std/localized";
import { blueprintBuilderOf } from "../blueprint/blueprint";

const I18n = localizedPluginOf({ default: "pt", others: ["en", "es"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.localizedOf(ctx.text) })),
	{ name: "Post" },
) {}

class Get extends useCaseOf({
	name: "Get",
	blueprint: blueprintOf((ctx) => ({ post: ctx.optional.string })),
	response: plain(() => ({ post: Post })),
	route: { method: "get", path: "/post" },
}) {
	override async execute(): Promise<never> {
		throw new Error("not called");
	}
}
class Save extends useCaseOf({
	name: "Save",
	blueprint: blueprintOf((ctx) => ({ title: ctx.localizedOf(ctx.text) })),
	response: listOf(blueprintOf((ctx) => ({ t: ctx.localizedOf(ctx.text) }))),
}) {
	override async execute(): Promise<never> {
		throw new Error("not called");
	}
}
/** Its input has a key `lang` of its own. */
class Ask extends useCaseOf({
	name: "Ask",
	blueprint: plain((ctx) => ({ lang: ctx.optional.string })),
	response: blueprintOf((ctx) => ({ t: ctx.localizedOf(ctx.text) })),
	route: { method: "get", path: "/ask" },
}) {
	override async execute(): Promise<never> {
		throw new Error("not called");
	}
}

const commands = [
	commandOf({ name: "Posts", useCases: { get: Get, save: Save, ask: Ask } }),
];
const output = outputOf({ name: "Blog", commands });
const stage = { output: { name: "Blog", statuses: output.statuses } };

type Doc = Record<string, never>;
const info = { title: "Blog", version: "1" };
const standalone = () =>
	outputOf({
		name: "Docs",
		commands,
		pipe: [openapi({ info })],
	}).build() as never as Doc;

function served(options: HttpOptions = {}): Doc {
	const table = compileRoutes(
		output.operations,
		{ ...options, docs: { path: "/openapi.json", info } },
		stage,
		{ source: "test" },
	);
	return JSON.parse(table.docs?.handle().body as string);
}

const at = (document: Doc, path: string, method: string) =>
	(document as never as { paths: Record<string, Record<string, never>> }).paths[
		path
	]?.[method] as never as {
		parameters?: { name: string; in: string; schema: object }[];
		requestBody?: { content: Record<string, { schema: never }> };
		responses: Record<
			string,
			{
				headers?: Record<string, object>;
				content: Record<string, { schema: never }>;
			}
		>;
	};
const bodyOf = (document: Doc, path: string, method: string) =>
	at(document, path, method).responses["200"]?.content["application/json"]
		?.schema as never as {
		properties: Record<string, never>;
		items: { properties: Record<string, never> };
	};
const either = {
	oneOf: [
		expect.objectContaining({ type: "object", required: ["pt"] }),
		expect.objectContaining({ type: "string" }),
	],
};

describe("OpenAPI of localized fields", () => {
	test("a response served with ?lang takes both shapes (#677)", () => {
		const document = standalone();
		const get = bodyOf(document, "/post", "get");
		const post = get.properties.post as never as {
			properties: { title: object };
		};
		expect(post.properties.title).toEqual(either);
		expect(bodyOf(document, "/posts/save", "post").items.properties.t).toEqual(
			either as never,
		);
		// The record named in the components stays as it is stored.
		const { components } = document as never as {
			components: { schemas: { Post: { properties: { title: object } } } };
		};
		expect(components.schemas.Post.properties.title).toMatchObject({
			type: "object",
		});
	});

	test("declares lang and Content-Language (#677)", () => {
		const get = at(standalone(), "/post", "get");
		expect(get.parameters).toContainEqual(
			expect.objectContaining({
				name: "lang",
				in: "query",
				required: false,
				schema: { type: "string", enum: ["pt", "en", "es"] },
			}),
		);
		expect(get.responses["200"]?.headers).toHaveProperty("Content-Language");
		expect(get.responses["200"]?.headers).not.toHaveProperty("Vary");
		// A body is what takes the languages of the input, by language.
		const save = at(standalone(), "/posts/save", "post");
		expect(save.parameters?.map(({ name }) => name)).toContain("lang");
		expect(save.requestBody?.content["application/json"]?.schema).toMatchObject(
			{ properties: { title: { type: "object" } } },
		);
	});

	test("an input with its own lang keeps it, and answers every language (#677)", () => {
		const ask = at(standalone(), "/ask", "get");
		expect(ask.parameters).toHaveLength(1);
		expect(ask.parameters?.[0]?.schema).toEqual({ type: "string" });
		expect(ask.responses["200"]?.headers).toBeUndefined();
		expect(bodyOf(standalone(), "/ask", "get").properties.t).toMatchObject({
			type: "object",
		});
	});

	test("negotiate adds Accept-Language and Vary (#677)", () => {
		const document = served({ languages: { negotiate: true } });
		for (const path of ["/post", "/ask"]) {
			const operation = at(document, path, "get");
			expect(operation.parameters).toContainEqual(
				expect.objectContaining({ name: "Accept-Language", in: "header" }),
			);
			expect(operation.responses["200"]?.headers).toHaveProperty("Vary");
			expect(operation.responses["200"]?.headers).toHaveProperty(
				"Content-Language",
			);
		}
		expect(bodyOf(document, "/ask", "get").properties.t).toEqual(
			either as never,
		);
		expect(
			at(served(), "/post", "get").parameters?.map(({ name }) => name),
		).not.toContain("Accept-Language");
	});
});
