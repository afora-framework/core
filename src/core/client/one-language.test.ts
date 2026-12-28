import { describe, expect, expectTypeOf, test } from "bun:test";
import { compileRoutes } from "../../adapters";
import { clientOf, contractOf, handlerTransport, listOf } from "../../client";
import {
	commandOf,
	InvalidClientDeclaration,
	implementationOf,
	outputOf,
	blueprintOf as plain,
} from "../../index";
import { Std } from "../../std/blueprint-plugin";
import { entityOf } from "../../std/entity";
import { localizedPluginOf } from "../../std/localized";
import { blueprintBuilderOf } from "../blueprint/blueprint";

const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);
class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.localizedOf(ctx.text),
		summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
		views: ctx.number,
	})),
	{ name: "Post" },
) {}

const GetPost = contractOf({
	name: "GetPost",
	blueprint: plain(() => ({})),
	response: blueprintOf((ctx) => ({
		post: Post,
		tags: listOf(blueprintOf((c) => ({ label: c.localizedOf(c.text) }))),
		note: ctx.localizedOf(ctx.text),
		by: ctx.string,
	})),
	route: { method: "get", path: "/post" },
});
const Ping = contractOf({
	name: "Ping",
	blueprint: plain(() => ({})),
	response: plain((ctx) => ({ ok: ctx.boolean })),
	route: { method: "get", path: "/ping" },
});

const post = () => new Post({ title: { pt: "Olá", en: "Hello" }, views: 1 });
class Get extends implementationOf(GetPost) {
	override async execute() {
		return {
			post: post(),
			tags: [{ label: { pt: "a", en: "b" } }],
			note: { pt: "n" },
			by: "x",
		};
	}
}
class Pong extends implementationOf(Ping) {
	override async execute() {
		return { ok: true };
	}
}

function api() {
	const output = outputOf({
		name: "Blog",
		commands: [commandOf({ name: "Blog", useCases: { get: Get, ping: Pong } })],
	});
	const table = compileRoutes(
		output.operations,
		{},
		{ output: { name: "Blog", statuses: output.statuses } },
		{ source: "test" },
	);
	const fetch = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const route = table.routes.find((each) => each.path === url.pathname);
		const result = route
			? await route.handle({
					param: () => undefined,
					query: () => Object.fromEntries(url.searchParams),
					header: (name) => request.headers.get(name) ?? undefined,
					text: () => request.text(),
				})
			: table.notFound();
		return new Response(result.body, {
			status: result.status,
			headers: result.headers,
		});
	};
	return clientOf(
		{ GetPost, Ping },
		{ transport: handlerTransport({ fetch }) },
	);
}

describe("clientOf with lang", () => {
	test("gives and types the answer in one language (#677)", async () => {
		const client = api();
		const one = await client.GetPost({}, { lang: "en" });
		expect(one).toMatchObject({
			post: { title: "Hello", views: 1 },
			tags: [{ label: "b" }],
			note: "n",
		});
		expectTypeOf(one.post.title).toEqualTypeOf<string>();
		expectTypeOf(one.post.summary).toEqualTypeOf<string | undefined>();
		expectTypeOf(one.tags[0]?.label).toEqualTypeOf<string | undefined>();
		expectTypeOf(one.note).toEqualTypeOf<string>();
		expectTypeOf(one.by).toEqualTypeOf<string>();
	});

	test("without lang gives every language (#677)", async () => {
		const every = await api().GetPost();
		expect(every.post.title).toEqual({ pt: "Olá", en: "Hello" });
		expectTypeOf(every.note.pt).toEqualTypeOf<string>();
	});

	test("refuses lang for a contract with no localized field (#677)", async () => {
		const client = api();
		const call = () =>
			client.Ping(
				{},
				// @ts-expect-error: Ping has nothing to read in a language
				{ lang: "en" },
			);
		await expect(call()).rejects.toThrow(InvalidClientDeclaration);
	});
});
