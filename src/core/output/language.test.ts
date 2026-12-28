import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	httpOptionsIssue,
} from "../../adapters";
import {
	commandOf,
	listOf,
	outputOf,
	blueprintOf as plain,
	useCaseOf,
} from "../../index";
import { Std } from "../../std/blueprint-plugin";
import { entityOf } from "../../std/entity";
import { localizedPluginOf } from "../../std/localized";
import { blueprintBuilderOf } from "../blueprint/blueprint";
import { propertyOf } from "../property/property";
import { ifMatchOf } from "./etag";

const I18n = localizedPluginOf({
	default: "pt",
	others: ["en", "es"],
	fallback: { es: ["en"] },
});
const blueprintOf = blueprintBuilderOf(Std, I18n);
const Code = propertyOf({
	name: "code",
	schema: Type.String(),
	default: "c",
	sensitive: true,
});
class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.localizedOf(ctx.text),
		code: ctx.localizedOf(Code),
	})),
	{ name: "Post", versioned: true },
) {}

const post = () =>
	new Post({ title: { pt: "Olá", en: "Hello" }, code: { pt: "a", es: "b" } });

let ran = 0;
class Get extends useCaseOf({
	name: "Get",
	blueprint: plain(() => ({})),
	response: plain(() => ({ post: Post })),
	route: { method: "get", path: "/post" },
}) {
	override async execute() {
		ran++;
		return { post: post() };
	}
}
class List extends useCaseOf({
	name: "List",
	blueprint: plain(() => ({})),
	response: listOf(blueprintOf((ctx) => ({ t: ctx.localizedOf(ctx.text) }))),
	route: { method: "get", path: "/list" },
}) {
	override async execute() {
		return [{ t: { pt: "x", en: "y" } }];
	}
}
/** Its input has a key `lang` of its own. */
class Ask extends useCaseOf({
	name: "Ask",
	blueprint: plain((ctx) => ({ lang: ctx.optional.string })),
	response: blueprintOf((ctx) => ({
		asked: ctx.optional.string,
		t: ctx.localizedOf(ctx.text),
	})),
	route: { method: "get", path: "/ask" },
}) {
	override async execute() {
		return { asked: this.input.lang, t: { pt: "x", en: "y" } };
	}
}
class Plain extends useCaseOf({
	name: "Plain",
	blueprint: plain(() => ({})),
	response: plain((ctx) => ({ a: ctx.string })),
	route: { method: "get", path: "/plain" },
}) {
	override async execute() {
		return { a: "a" };
	}
}

class Parts extends useCaseOf({
	name: "Parts",
	blueprint: plain(() => ({})),
	parts: plain((ctx) => ({ n: ctx.integer })),
	response: blueprintOf((ctx) => ({ t: ctx.localizedOf(ctx.text) })),
	route: { method: "get", path: "/parts" },
}) {
	override async *execute() {
		yield { n: 1 };
		return { t: { pt: "x", en: "y" } };
	}
}

const output = outputOf({
	name: "Api",
	commands: [
		commandOf({
			name: "Posts",
			useCases: { get: Get, list: List, ask: Ask, plain: Plain, parts: Parts },
		}),
	],
});
const stage = { output: { name: "Api", statuses: output.statuses } };

async function call(
	path: string,
	query: Record<string, string> = {},
	headers: Record<string, string> = {},
	options: HttpOptions = {},
) {
	const table = compileRoutes(output.operations, options, stage, {
		source: "test",
	});
	const route = table.routes.find((one) => one.path === path);
	const request: HttpRequest = {
		param: () => undefined,
		query: () => query,
		header: (name) => headers[name],
		text: () => "",
	};
	const result = await (route as NonNullable<typeof route>).handle(request);
	return { ...result, json: JSON.parse(result.body ?? "null") };
}
const negotiate: HttpOptions = { languages: { negotiate: true } };

describe("?lang", () => {
	test("answers every language without it (#677)", async () => {
		const answer = await call("/post");
		expect(answer.json.post.title).toEqual({ pt: "Olá", en: "Hello" });
		expect(answer.headers["content-language"]).toBeUndefined();
		expect(answer.headers.vary).toBeUndefined();
		expect(answer.headers.etag).toBe('"1"');
	});

	test("answers one language, and says which (#677)", async () => {
		const answer = await call("/post", { lang: "en-US" });
		expect(answer.status).toBe(200);
		expect(answer.json.post.title).toBe("Hello");
		expect(answer.headers["content-language"]).toBe("en");
		expect(answer.headers.vary).toBeUndefined();
	});

	test("says the fallback it used (#677)", async () => {
		const answer = await call("/post", { lang: "fr" });
		expect(answer.json.post.title).toBe("Olá");
		expect(answer.headers["content-language"]).toBe("pt");
	});

	test("keeps a sensitive field masked, and its languages out of the header (#677)", async () => {
		const answer = await call("/post", { lang: "es" });
		expect(answer.json.post.title).toBe("Hello");
		expect(answer.json.post.code).toBe("********");
		expect(answer.headers["content-language"]).toBe("en");
	});

	test("gives each shape and language its own ETag, which If-Match takes (#677)", async () => {
		const tags = await Promise.all(
			([{}, { lang: "en" }, { lang: "pt" }] as Record<string, string>[]).map(
				async (query) => (await call("/post", query)).headers.etag as string,
			),
		);
		expect(new Set(tags).size).toBe(3);
		expect(tags.map(ifMatchOf)).toEqual([1, 1, 1]);
		expect(ifMatchOf('W/"3;en-us+pt"')).toBe(3);
		expect(ifMatchOf('"3;a","4"')).toBeNull();
	});

	test("reads a list (#677)", async () => {
		const answer = await call("/list", { lang: "en" });
		expect(answer.json).toEqual([{ t: "y" }]);
		expect(answer.headers["content-language"]).toBe("en");
	});

	test("refuses a tag that is not well-formed, before the use case runs (#677)", async () => {
		const before = ran;
		for (const lang of ["", "en_US", "*", "e", "en-", "pt BR"]) {
			const answer = await call("/post", { lang });
			expect(answer.status).toBe(400);
			expect(answer.json.title).toBe("InvalidLanguage");
		}
		expect(ran).toBe(before);
	});

	test("refuses a tag of more than 35 characters or 8 subtags (#677)", async () => {
		const before = ran;
		const eight = "en-a1-a2-a3-a4-a5-a6-a7";
		const long = `en-${"abcdefgh-".repeat(3)}abcde`;
		for (const lang of [`en${"-aa".repeat(5000)}`, `${eight}-a8`, `${long}x`]) {
			const answer = await call("/post", { lang });
			expect(answer.status).toBe(400);
			expect(answer.json.title).toBe("InvalidLanguage");
		}
		expect(ran).toBe(before);
		expect(long).toHaveLength(35);
		for (const lang of [eight, long]) {
			expect((await call("/post", { lang })).status).toBe(200);
		}
	});

	test("leaves an answer in parts a stream, with every language (#677)", async () => {
		const table = compileRoutes(output.operations, {}, stage, {
			source: "test",
		});
		const route = table.routes.find((one) => one.path === "/parts");
		const answer = await (route as NonNullable<typeof route>).handle({
			param: () => undefined,
			query: () => ({ lang: "en" }),
			header: (name) => (name === "accept" ? "text/event-stream" : undefined),
			text: () => "",
			takesStream: true,
		});
		expect(answer.stream).toBeDefined();
		expect(await new Response(answer.stream).text()).toContain(
			'{"t":{"pt":"x","en":"y"}}',
		);
		// Without a stream, the one answer is read in the language.
		expect((await call("/parts", { lang: "en" })).json).toEqual({ t: "y" });
	});

	test("leaves the key lang of an input to the input (#677)", async () => {
		const answer = await call("/ask", { lang: "en" });
		expect(answer.json).toEqual({ asked: "en", t: { pt: "x", en: "y" } });
		expect(answer.headers["content-language"]).toBeUndefined();
		const negotiated = await call(
			"/ask",
			{ lang: "zz" },
			{ "accept-language": "en" },
			negotiate,
		);
		expect(negotiated.json).toEqual({ asked: "zz", t: "y" });
	});

	test("is ignored as today where the response has nothing localized (#677)", async () => {
		for (const lang of ["en", "not a tag"]) {
			const before = await call("/plain", { other: lang });
			const answer = await call("/plain", { lang }, {}, negotiate);
			expect(answer.status).toBe(before.status);
			expect(answer.json.title).toBe(before.json.title);
			expect(answer.headers.vary).toBeUndefined();
		}
	});
});

describe("languages: { negotiate }", () => {
	const header = (value: string) => ({ "accept-language": value });

	test("reads Accept-Language only when asked to (#677)", async () => {
		const answer = await call("/post", {}, header("en"));
		expect(answer.json.post.title).toEqual({ pt: "Olá", en: "Hello" });
	});

	test("takes the first range by weight that matches, and varies (#677)", async () => {
		const answer = await call(
			"/post",
			{},
			header("fr-CH, es;q=0.5, pt;q=0.2, en;q=0.8, de;q=0"),
			negotiate,
		);
		expect(answer.json.post.title).toBe("Hello");
		expect(answer.headers["content-language"]).toBe("en");
		expect(answer.headers.vary).toBe("Accept-Language");
		expect(answer.headers.etag).not.toBe('"1"');
	});

	test("skips a tag too long, and reads 20 ranges and 1,000 characters (#677)", async () => {
		const unread = async (value: string) =>
			(await call("/post", {}, header(value), negotiate)).json.post.title;
		expect(await unread(`pt${"-aa".repeat(20)}, en;q=0.5`)).toBe("Hello");
		expect(await unread(`${"fr, ".repeat(19)}en`)).toBe("Hello");
		expect(await unread(`${"fr, ".repeat(20)}en`)).toBe("Olá");
		const padded = (length: number) => `fr;x=${"a".repeat(length - 5)}`;
		expect(await unread(`${padded(997)},en`)).toBe("Hello");
		// Cut in the middle, a range says nothing: `en-x1` is not read as `en`.
		expect(await unread(`${padded(997)},en-x1`)).toBe("Olá");
	});

	test("lets lang win (#677)", async () => {
		const answer = await call("/post", { lang: "pt" }, header("en"), negotiate);
		expect(answer.json.post.title).toBe("Olá");
		expect(answer.headers.vary).toBe("Accept-Language");
	});

	test("gives the default without a match (#677)", async () => {
		const answer = await call("/post", {}, header("fr"), negotiate);
		expect(answer.json.post.title).toBe("Olá");
	});

	test("gives every language without a preference, and still varies (#677)", async () => {
		for (const value of ["", "*", ";;,", "en;q=0"]) {
			const answer = await call("/post", {}, header(value), negotiate);
			expect(answer.json.post.title).toEqual({ pt: "Olá", en: "Hello" });
			expect(answer.headers.vary).toBe("Accept-Language");
			expect(answer.headers.etag).toBe('"1"');
		}
	});

	test("checks the option (#677)", () => {
		expect(httpOptionsIssue(negotiate, "hono")).toBeUndefined();
		for (const languages of [true, { negotiate: "yes" }, { other: 1 }]) {
			expect(
				httpOptionsIssue({ languages } as unknown as HttpOptions, "hono"),
			).toContain("hono.languages");
		}
	});
});
