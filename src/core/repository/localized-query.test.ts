import { describe, expect, it } from "bun:test";
import Type from "typebox";
import { Std } from "../../std/blueprint-plugin";
import { entityOf } from "../../std/entity";
import { localizedPluginOf } from "../../std/localized";
import { blueprintBuilderOf } from "../blueprint/blueprint";
import { propertyOf } from "../property/property";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "./exceptions";
import { inMemoryProvider } from "./in-memory";
import { repositoryOf } from "./repository";
import type { RepositoryQuery } from "./types/query.interface";

const Code = propertyOf({
	name: "code",
	schema: Type.String(),
	default: "a",
	sensitive: true,
});
const I18n = localizedPluginOf({ default: "pt", others: ["en", "es"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Post extends entityOf(
	blueprintOf((ctx) => ({
		kind: ctx.string,
		title: ctx.localizedOf(ctx.string),
		subtitle: ctx.optionalOf(ctx.localizedOf(ctx.string)),
		secret: ctx.localizedOf(Code),
		address: blueprintOf((c) => ({ city: c.string })),
	})),
	{ name: "LocalizedPost" },
) {}

const Posts = repositoryOf({
	entity: Post,
	actions: ["create", "findMany", "findCursor", "explain"],
	indexes: {
		byTitle: { where: ["kind"], orderBy: "title.pt" },
		bySubtitle: { where: ["subtitle.en"] },
	},
});

/** A provider that says nothing of localized keys. */
const without = () => {
	const provider = inMemoryProvider();
	const { localized: _, ...capabilities } = provider.capabilities;
	return { ...provider, capabilities };
};

const reasonOf = async (call: Promise<unknown>): Promise<string> => {
	const error = await call.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return String(
		(error as InstanceType<typeof InvalidRepositoryQuery>).details?.reason,
	);
};

describe("queries over one language of a localized field", () => {
	it("filters, orders and reads by cursor, an absent language first (#677)", async () => {
		const create = (pt: string, subtitle?: { pt: string; en?: string }) =>
			Posts.create({
				kind: "a",
				title: { pt },
				secret: { pt: "s" },
				address: { city: "x" },
				...(subtitle === undefined ? {} : { subtitle }),
			});
		await create("Beta", { pt: "1", en: "b" });
		await create("Alfa");
		await create("Gama", { pt: "2", en: "a" });
		const titles = async (
			query: RepositoryQuery<typeof Post>,
		): Promise<string[]> =>
			(await Posts.findMany(query)).map((post) => post.title.pt);
		expect(await titles({ where: { "title.pt": "Alfa" } })).toEqual(["Alfa"]);
		expect(
			await titles({
				where: { "title.pt": { gt: "Alfa" } },
				orderBy: [{ key: "title.pt", direction: "desc" }],
			}),
		).toEqual(["Gama", "Beta"]);
		expect(await titles({ orderBy: [{ key: "subtitle.en" }] })).toEqual([
			"Alfa",
			"Gama",
			"Beta",
		]);
		const seen: string[] = [];
		let after: string | undefined;
		do {
			const page = await Posts.findCursor({
				orderBy: [{ key: "subtitle.en", direction: "desc" }],
				limit: 1,
				...(after === undefined ? {} : { after }),
			});
			seen.push(...page.items.map((post) => post.title.pt));
			after = page.next;
		} while (after !== undefined);
		expect(seen).toEqual(["Beta", "Gama", "Alfa"]);
		expect(
			await Posts.explain({
				where: { kind: "a" },
				orderBy: [{ key: "title.pt" }],
			}),
		).toEqual({ access: "index", index: "byTitle" });
	});

	it("types the paths of declared languages only (#677)", () => {
		const check = () => {
			Posts.findMany({ where: { "title.en": { startsWith: "a" } } });
			Posts.findMany({ orderBy: [{ key: "subtitle.es" }] });
			// @ts-expect-error: not a declared language
			Posts.findMany({ where: { "title.fr": "a" } });
			// @ts-expect-error: not a localized field
			Posts.findMany({ orderBy: [{ key: "address.city" }] });
			// @ts-expect-error: a text takes a text
			Posts.findMany({ where: { "title.pt": 1 } });
			repositoryOf({
				entity: Post,
				actions: ["findMany"],
				// @ts-expect-error: not a declared language
				indexes: { byTitle: { where: ["title.fr"] } },
			});
		};
		expect(typeof check).toBe("function");
	});

	it("refuses an undeclared language, a sensitive field and a folded text (#677)", async () => {
		const find = (where: object) =>
			reasonOf(Posts.findMany({ where: where as never }));
		expect(await find({ "title.fr": "a" })).toBe(
			'"fr" is not a language of "title": pt, en, es.',
		);
		expect(await find({ or: [{ "title.fr": "a" }] })).toContain('"fr"');
		expect(await find({ "address.city": "a" })).toBe(
			'Unknown query field "address.city".',
		);
		expect(await find({ "secret.pt": { gt: "a" } })).toContain("sensitive");
		expect(await find({ "title.pt": { contains: "a" } })).toBe(
			'"contains" of "title.pt" needs { exact: true } to compare the values as they are stored.',
		);
		expect(
			await reasonOf(
				Posts.findCursor({ orderBy: [{ key: "secret.pt" }] as never }),
			),
		).toContain("sensitive");
	});

	it("refuses at declaration an index of a language, without the capability (#677)", () => {
		expect(() =>
			repositoryOf({
				entity: Post,
				provider: without(),
				actions: ["findMany"],
				indexes: { byTitle: { where: ["title.pt"] } },
			}),
		).toThrow(InvalidRepositoryDeclaration);
		expect(() =>
			repositoryOf({
				entity: Post,
				actions: ["findMany"],
				indexes: { byTitle: { where: ["title.fr"] as never } },
			}),
		).toThrow('"fr" is not a language of "title"');
	});

	it("refuses a query of a language before the provider is called (#677)", async () => {
		const Plain = repositoryOf({
			entity: Post,
			provider: without(),
			actions: ["findMany"],
		});
		expect(
			await reasonOf(Plain.findMany({ where: { "title.pt": "a" } })),
		).toContain("capabilities.localized");
		expect(
			await reasonOf(Plain.findMany({ orderBy: [{ key: "title.pt" }] })),
		).toContain("capabilities.localized");
	});
});
