import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	type AnyFormula,
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
	formulaPlanOf,
	InvalidFormula,
} from "../../experimental";
import {
	blueprintOf,
	entityOf,
	enumOf,
	optionalOf,
	Publishable,
	propertyOf,
	recordOf,
	recordPluginOf,
} from "../../index";
import { markReviewed, Reviews } from "./entries.fixtures";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const entriesOf = (formula: AnyFormula) =>
	formulaEntriesOf(formulaCatalogOf(formula), { export: "Formulas" });
/** Why `run` is refused. */
function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof InvalidFormula) return error.message;
		throw error;
	}
	throw new Error("Expected it to be refused");
}

describe("formulaOption", () => {
	test("puts the value of an option in a part, as give would (#654)", () => {
		const listed = formulaOf("listed", {
			options: {
				by: { type: "keys", kinds: ["text"] },
				order: { type: "key", kinds: ["text"], optional: true },
			},
			indexes: {
				byIt: {
					where: ["createdAt", formulaOption("by")],
					orderBy: formulaOption("order"),
				},
			},
		});
		const { listed: use } = formulaCatalogOf(listed).context;
		const Two = blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text }));
		const plan = formulaPlanOf(
			entityOf(Two, { formulas: [use({ by: ["title", "body"] })] }),
		);
		expect(plan?.parts.map(({ value, origin }) => ({ value, origin }))).toEqual(
			[
				{
					value: { where: ["createdAt", "title", "body"] },
					origin: { formula: "listed", version: "1.0.0", option: "by" },
				} as never,
			],
		);
		const ordered = formulaPlanOf(
			entityOf(Two, { formulas: [use({ by: ["title"], order: "body" })] }),
		);
		expect(ordered?.parts[0]?.value).toEqual({
			where: ["createdAt", "title"],
			orderBy: "body",
		} as never);
	});

	test("refuses an option the formula does not have (#654)", () => {
		expect(
			refusal(() =>
				formulaOf("listed", {
					indexes: { byIt: { where: [formulaOption("by")] } },
				}),
			),
		).toContain('a part takes the option "by", which it does not have');
	});
});

describe("formulaCatalogOf", () => {
	test("has the plugins of its formulas by name, to write one out (#654)", () => {
		expect(Object.keys(Reviews.recordPlugins)).toEqual(["reviewable"]);
		expect(Reviews.useCasePlugins.markReviewed).toBe(markReviewed);
		class Post extends entityOf(Fields, {
			plugins: [Reviews.recordPlugins.reviewable],
		}) {}
		const at: string | undefined = new Post({ title: "a", stars: 3 }).review()
			.reviewedAt;
		expect(typeof at).toBe("string");
		// @ts-expect-error the catalog applies no such plugin
		expect(Reviews.recordPlugins.other).toBeUndefined();
	});
});

describe("formulaEntriesOf", () => {
	test("gives the formulas of a catalog as data (#654)", () => {
		const entries = formulaEntriesOf(Reviews, { export: "Reviews" });
		expect(JSON.parse(JSON.stringify(entries))).toEqual(entries);
		expect(entries).toEqual([
			{
				name: "reviewable",
				export: "Reviews",
				version: "1.2.0",
				description: "A date of review, and the use case that sets it.",
				options: { by: { type: "key", kinds: ["text"] } },
				requires: { keys: { title: "text" } },
				keeps: ["review"],
				recordPlugins: [
					{
						name: "reviewable",
						version: "1.0.0",
						fields: {
							reviewedAt: { type: "dateTime", optional: true },
							stars: { type: "integer", with: { min: 1, max: 5 } },
						},
						change: ["stars"],
						members: ["review"],
					},
				],
				useCasePlugins: [
					{
						name: "markReviewed",
						version: "1.0.0",
						description: "Marks an entity as reviewed.",
						actions: ["findById", "update"],
						plugins: ["reviewable"],
					},
				],
				gives: {
					useCases: {
						review: {
							plugin: "markReviewed",
							route: { method: "post", path: "/{id}/review" },
						},
					},
					operations: { create: { omit: ["reviewedAt"] } },
					indexes: { byIt: { where: [{ $option: "by" }] } },
				},
			},
		]);
	});

	test("tells each kind of field, and a standard plugin by its name (#654)", () => {
		const Code = propertyOf({ name: "code", schema: Type.String() });
		const Fielded = recordPluginOf(
			"fielded",
			class extends recordOf(
				blueprintOf((ctx) => ({
					code: Code,
					maybe: optionalOf(Code),
					tags: ctx.list.string,
					level: enumOf(["low", "high"]),
					price: ctx.money({ currency: "BRL" }),
					size: blueprintOf((inner) => ({ width: inner.number })),
				})),
			) {},
		);
		const [entry] = entriesOf(
			formulaOf("fielded", {
				plugins: [Fielded, Publishable],
				options: { label: { type: "value", field: optionalOf(Code) } },
			}),
		);
		expect(entry?.recordPlugins).toEqual([
			{
				name: "fielded",
				version: "1.0.0",
				fields: {
					code: { name: "code", schema: { type: "string" } },
					maybe: { name: "code", schema: { type: "string" }, optional: true },
					tags: { type: "string", list: true },
					level: { enum: ["low", "high"] },
					price: { money: { currency: "BRL" } },
					size: { fields: { width: "number" } },
				},
			},
			"publishable",
		]);
	});

	test("refuses what data cannot tell, or a spec would read as a standard one (#654)", () => {
		const named = (name: string) =>
			recordPluginOf(name, class extends recordOf(Fields) {});
		expect(
			refusal(() => entriesOf(formulaOf("a", { give: () => ({}) }))),
		).toContain("formulaOption");
		expect(refusal(() => entriesOf(formulaOf("publishable", {})))).toContain(
			"standard one",
		);
		expect(
			refusal(() => entriesOf(formulaOf("a", { plugins: [named("ownable")] }))),
		).toContain('"ownable" has the name of a standard one');
		expect(
			refusal(() =>
				entriesOf(
					formulaOf("a", { useCases: { go: { plugin: "unheardOf" } } }),
				),
			),
		).toContain('names the plugin "unheardOf"');
		expect(
			refusal(() =>
				entriesOf(
					formulaOf("a", {
						useCases: {
							go: { plugin: "publish", options: { before: () => {} } },
						},
					}),
				),
			),
		).toContain("useCases.go.options.before is not JSON");
		expect(
			refusal(() =>
				formulaEntriesOf(
					formulaCatalogOf(
						formulaOf("a", { plugins: [named("same")] }),
						formulaOf("b", { plugins: [named("same")] }),
					),
					{ export: "Formulas" },
				),
			),
		).toContain('two record plugins named "same"');
	});
});
