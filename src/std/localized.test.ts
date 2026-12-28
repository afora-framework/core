import { describe, expect, expectTypeOf, test } from "bun:test";
import { Type } from "typebox";
import { blueprintBuilderOf } from "../core/blueprint/blueprint";
import { localizedInfoOf } from "../core/blueprint/localized-info";
import { propertyOf } from "../core/property/property";
import { inMemoryProvider } from "../core/repository/in-memory";
import { repositoryOf } from "../core/repository/repository";
import { Std } from "./blueprint-plugin";
import { entityOf } from "./entity";
import { InvalidLanguages } from "./exceptions";
import { localizedPluginOf } from "./localized";

const I18n = localizedPluginOf({
	default: "pt",
	others: ["en", "pt-BR", "es"],
	fallback: { es: ["en"] },
});
const blueprintOf = blueprintBuilderOf(Std, I18n);

const Code = propertyOf({
	name: "code",
	schema: Type.String({ minLength: 2 }),
	default: "ab",
	sensitive: true,
	preHandle: (value) => value.trim().toUpperCase(),
});

const Post = blueprintOf((ctx) => ({
	title: ctx.localizedOf(ctx.text),
	code: ctx.optionalOf(ctx.localizedOf(Code)),
}));

describe("localizedPluginOf", () => {
	const refused: [string, Parameters<typeof localizedPluginOf>[0]][] = [
		["a tag that is not well-formed", { default: "pt_BR", others: [] }],
		["an empty tag", { default: "", others: [] }],
		["a tag in another case", { default: "pt-br", others: [] }],
		["a replaced tag", { default: "pt", others: ["iw"] }],
		["a duplicate", { default: "pt", others: ["en", "en"] }],
		["the default among the others", { default: "pt", others: ["pt"] }],
		[
			"a fallback of an unknown language",
			{ default: "pt", others: ["en"], fallback: { fr: ["en"] } },
		],
		[
			"a fallback to an unknown language",
			{ default: "pt", others: ["en"], fallback: { en: ["fr"] } },
		],
		[
			"a language twice in a chain",
			{ default: "pt", others: ["en", "es"], fallback: { es: ["en", "en"] } },
		],
		[
			"a language falling back to itself",
			{ default: "pt", others: ["en"], fallback: { en: ["en"] } },
		],
		[
			"a cycle",
			{
				default: "pt",
				others: ["en", "es", "fr"],
				fallback: { en: ["es"], es: ["fr"], fr: ["en"] },
			},
		],
	];
	test.each(refused)("refuses %s (#677)", (_name, options) => {
		expect(() => localizedPluginOf(options)).toThrow(InvalidLanguages);
	});

	test("takes chains that share a language (#677)", () => {
		expect(() =>
			localizedPluginOf({
				default: "pt",
				others: ["en", "es", "fr"],
				fallback: { es: ["en"], fr: ["es", "en"], en: ["pt"] },
			}),
		).not.toThrow();
	});
});

describe("localizedOf", () => {
	test("refuses what is not one value (#677)", () => {
		const build = (field: unknown) => () =>
			blueprintOf((ctx) => ({
				title: ctx.localizedOf(field as typeof ctx.text),
			}));
		const Name = blueprintOf((ctx) => ({ name: ctx.text }));
		blueprintOf((ctx) => {
			for (const field of [
				ctx.list.text,
				ctx.listOf(ctx.text),
				Name,
				class {},
				ctx.file,
				ctx.fileOf({ maxBytes: 1 }),
				ctx.optional.text,
				ctx.slug,
				ctx.json,
				ctx.money({ currency: ["BRL", "USD"] }),
				ctx.sequence(),
				ctx.variantOf("kind", { a: Name }),
				ctx.localizedOf(ctx.text),
			]) {
				expect(build(field)).toThrow(InvalidLanguages);
			}
			return {};
		});
	});

	test("takes a property of one value (#677)", () => {
		expect(() =>
			blueprintOf((ctx) => ({
				a: ctx.localizedOf(ctx.string),
				b: ctx.localizedOf(ctx.email),
				c: ctx.localizedOf(ctx.url),
				d: ctx.localizedOf(ctx.dateTime),
				e: ctx.localizedOf(ctx.integer),
				f: ctx.localizedOf(ctx.boolean),
				g: ctx.localizedOf(ctx.enumOf(["on", "off"])),
				h: ctx.localizedOf(ctx.ip),
				i: ctx.localizedOf(ctx.text({ max: 3 })),
			})),
		).not.toThrow();
	});

	test("requires the default and leaves the others optional (#677)", () => {
		expect(Post.safeParse({ title: { pt: "a" } }).issues).toBeUndefined();
		expect(Post.safeParse({ title: { en: "a" } }).issues).toMatchObject([
			{ code: "required", path: ["title", "pt"] },
		]);
	});

	test("refuses a language that is not declared, at its path (#677)", () => {
		expect(
			Post.safeParse({ title: { pt: "a", fr: "b" } }).issues,
		).toMatchObject([{ code: "undeclared_key", path: ["title", "fr"] }]);
	});

	test("runs the rules of the property in each language (#677)", () => {
		const parsed = Post.safeParse({
			title: { pt: " a ", "pt-BR": " b " },
			code: { pt: " ab ", en: "cd" },
		});
		expect(parsed.issues).toBeUndefined();
		expect(parsed.issues === undefined && parsed.value).toEqual({
			title: { pt: "a", "pt-BR": "b" },
			code: { pt: "AB", en: "CD" },
		});
		expect(
			Post.safeParse({ title: { pt: "a", en: " " }, code: { pt: "a" } }).issues,
		).toMatchObject([{ path: ["title", "en"] }, { path: ["code", "pt"] }]);
	});

	test("keeps the languages, the default and the fallback (#677)", () => {
		const info = {
			default: "pt",
			others: ["en", "pt-BR", "es"],
			fallback: { es: ["en"] },
		};
		expect(localizedInfoOf(Post.properties.title)).toEqual(info);
		expect(localizedInfoOf(Post.properties.code)).toEqual(info);
		expect(localizedInfoOf(Post)).toBeUndefined();
		expect(Object.keys(Post.properties.title.properties)).toEqual([
			"pt",
			"en",
			"pt-BR",
			"es",
		]);
	});

	test("does not change with the options it was given (#677)", () => {
		const others = ["en"];
		const plugin = localizedPluginOf({ default: "pt", others });
		others.push("nonsense tag");
		const Made = blueprintBuilderOf(
			Std,
			plugin,
		)((ctx) => ({ title: ctx.localizedOf(ctx.text) }));
		expect(localizedInfoOf(Made.properties.title)?.others).toEqual(["en"]);
	});

	test("types the value by language (#677)", () => {
		const parsed = Post.safeParse({});
		if (parsed.issues !== undefined) return;
		expectTypeOf(parsed.value.title).toEqualTypeOf<{
			pt: string;
			en?: string;
			"pt-BR"?: string;
			es?: string;
		}>();
		expectTypeOf(parsed.value.code).toEqualTypeOf<
			{ pt: string; en?: string; "pt-BR"?: string; es?: string } | undefined
		>();
	});

	test("is masked in every language when sensitive, and round-trips a repository (#677)", async () => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.localizedOf(ctx.text),
				code: ctx.localizedOf(Code),
			})),
			{ name: "Doc", change: ["title"] },
		) {}
		const title = { pt: "a", "pt-BR": "c" };
		const doc = new Doc({ title, code: { pt: "xy", en: "zw" } });
		const json = doc.toJSON();
		expect(json.title).toEqual(title);
		expect(JSON.stringify(json)).not.toMatch(/XY|ZW/);
		expect(
			Doc.safeParse({ title: { pt: "a", fr: "b" } }).issues?.[0]?.path,
		).toEqual(["title", "fr"]);

		const Docs = repositoryOf({
			entity: Doc,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "update"],
		});
		const { id } = await Docs.create(doc);
		const found = (await Docs.findById(id)) as Doc;
		expect(found.title).toEqual(title);
		expect(found.code).toEqual({ pt: "XY", en: "ZW" });
		await Docs.update(found.change.title({ pt: "z", en: "e" }));
		expect((await Docs.findById(id))?.title).toEqual({ pt: "z", en: "e" });
	});
});
