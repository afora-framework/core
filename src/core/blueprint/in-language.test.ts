import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { Std } from "../../std/blueprint-plugin";
import { entityOf } from "../../std/entity";
import { localizedPluginOf } from "../../std/localized";
import { propertyOf } from "../property/property";
import { blueprintBuilderOf } from "./blueprint";
import { localizedFieldsOf } from "./has-localized";
import { inLanguage, mapLocalized } from "./in-language";
import { listOf } from "./list";

const I18n = localizedPluginOf({
	default: "pt",
	others: ["en", "es", "pt-BR"],
	fallback: { es: ["en"] },
});
const blueprintOf = blueprintBuilderOf(Std, I18n);
const Code = propertyOf({
	name: "code",
	schema: Type.String(),
	default: "c",
	sensitive: true,
});
const Tag = blueprintOf((ctx) => ({ label: ctx.localizedOf(ctx.text) }));
class Author extends entityOf(
	blueprintOf((ctx) => ({
		bio: ctx.localizedOf(ctx.text),
		note: ctx.localizedOf(ctx.text),
	})),
	{ name: "Author", sensitive: ["note"] },
) {}
const Post = blueprintOf((ctx) => ({
	id: ctx.integer,
	title: ctx.localizedOf(ctx.text),
	summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
	code: ctx.optionalOf(ctx.localizedOf(Code)),
	tags: ctx.listOf(Tag),
	names: ctx.listOf(ctx.localizedOf(ctx.text)),
	author: ctx.optionalOf(Author),
	block: ctx.optionalOf(
		ctx.variantOf("kind", {
			text: blueprintOf((c) => ({ body: c.localizedOf(c.text) })),
			rule: blueprintOf(() => ({})),
		}),
	),
}));

const value = () => ({
	id: 1,
	title: { pt: "Olá", en: "Hello" },
	tags: [{ label: { pt: "um", es: "uno" } }],
	names: [{ pt: "a", en: "b" }],
	block: { kind: "text", body: { pt: "corpo" } },
});

describe("inLanguage", () => {
	test("gives every localized field in the language asked, at any depth (#677)", () => {
		expect(inLanguage(Post, value(), "en")).toEqual({
			value: {
				id: 1,
				title: "Hello",
				tags: [{ label: "um" }],
				names: ["b"],
				block: { kind: "text", body: "corpo" },
			},
			used: ["en", "pt"],
		});
	});

	test("reads along the chain of the language, then the default (#677)", () => {
		const given = { pt: "p", en: "e" };
		const Box = blueprintOf((ctx) => ({ title: ctx.localizedOf(ctx.text) }));
		expect(inLanguage(Box, { title: given }, "es")).toEqual({
			value: { title: "e" },
			used: ["en"],
		});
		expect(inLanguage(Box, { title: { pt: "p" } }, "es").used).toEqual(["pt"]);
	});

	test("looks the language up once per call, not once per value (#677)", () => {
		const Rows = listOf(
			blueprintOf((ctx) => ({
				title: ctx.localizedOf(ctx.text),
				body: ctx.localizedOf(ctx.text),
			})),
		);
		const rows = Array.from({ length: 50 }, () => ({
			title: { pt: "p", en: "e" },
			body: { pt: "p" },
		}));
		let lookups = 0;
		const asked = new Proxy(["en"], {
			get(tags, key) {
				if (key === Symbol.iterator) lookups++;
				return Reflect.get(tags, key);
			},
		});
		expect(inLanguage(Rows, rows, asked).used).toEqual(["en", "pt"]);
		expect(lookups).toBe(1);
	});

	test("matches a tag by lookup, and takes the default without a match (#677)", () => {
		const Box = blueprintOf((ctx) => ({ title: ctx.localizedOf(ctx.text) }));
		const title = { pt: "p", en: "e", "pt-BR": "br" };
		for (const [asked, given] of [
			["en-US", "e"],
			["EN", "e"],
			["pt-br", "br"],
			["pt-PT", "p"],
			["en-x-private", "e"],
			["fr", "p"],
		]) {
			expect(inLanguage(Box, { title }, asked as string).value).toEqual({
				title: given,
			});
		}
	});

	test("reads a record, by its toJSON, and leaves what is masked out of used (#677)", () => {
		const author = new Author({
			bio: { pt: "b", en: "bee" },
			note: { pt: "secret", en: "secret" },
		});
		const read = inLanguage(Post, { ...value(), author }, "en");
		const json = read.value as { author: { bio: string; note: string } };
		expect(json.author.bio).toBe("bee");
		expect(json.author.note).toBe("********");
		const only = blueprintOf((ctx) => ({
			code: ctx.localizedOf(Code),
			author: Author,
		}));
		expect(
			inLanguage(
				only,
				{
					code: { pt: "********", en: "********" },
					author: { note: { pt: "********", en: "********" } },
				},
				"en",
			),
		).toEqual({
			value: { code: "********", author: { note: "********" } },
			used: [],
		});
	});

	test("does not change its input, and passes what is not there (#677)", () => {
		const given = value();
		inLanguage(Post, given, "en");
		expect(given).toEqual(value());
		expect(inLanguage(Post, null, "en")).toEqual({ value: null, used: [] });
		expect(inLanguage(Post, { id: 2 }, "en").value).toEqual({ id: 2 });
	});

	test("reads a list as the response (#677)", () => {
		expect(
			inLanguage(
				blueprintOf((ctx) => ({ t: ctx.listOf(Tag) })).properties.t,
				[{ label: { pt: "x" } }],
				"en",
			),
		).toEqual({ value: [{ label: "x" }], used: ["pt"] });
	});
});

describe("mapLocalized", () => {
	const builder = blueprintBuilderOf(
		Std,
		localizedPluginOf({ default: "pt", others: ["en"] }),
	);
	const Note = builder((ctx) => ({
		title: ctx.localizedOf(ctx.text),
		summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
		lines: ctx.optionalOf(
			listOf(builder((line) => ({ text: line.localizedOf(line.text) }))),
		),
	}));

	test("says the languages of each field, and of those with no value when asked (#657)", () => {
		expect(localizedFieldsOf(Note as never)).not.toEqual([]);
		const seen = (absent: boolean) => {
			const paths: string[] = [];
			mapLocalized(
				Note as never,
				{ title: { pt: "a" } },
				(_info, values, path) => {
					paths.push(path);
					return values;
				},
				{ absent },
			);
			return paths;
		};
		expect(seen(false)).toEqual(["title"]);
		expect(seen(true).sort()).toEqual(["lines.text", "summary", "title"]);
	});
});
