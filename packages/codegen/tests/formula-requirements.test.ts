import { describe, expect, test } from "bun:test";
import { viewOf } from "@afora/core";
import {
	type AnyFormula,
	formulaCatalogOf,
	formulaOf,
} from "@afora/core/experimental";
import { type Spec, type SpecIssue, validateSpec } from "../src";
import {
	expandFormulas,
	formulaWarningsOf,
	withFormulaIssues,
} from "../src/formulas";
import { applied } from "../src/json-patch";

const searchable = formulaOf("searchable", {
	options: { keys: { type: "keys", kinds: ["text"] } },
	give: (_model, { keys }) => ({
		indexes: Object.fromEntries(
			keys.map((key) => [`by_${key}`, { where: [key] }]),
		),
	}),
});

const specWith = (entry: unknown, more: Record<string, unknown> = {}): Spec =>
	({
		version: 1,
		name: "shop",
		properties: {
			Secret: { opaque: true, ref: "Secret", import: "./secret" },
		},
		entities: {
			Item: {
				fields: {
					title: "text",
					stock: "integer",
					pin: "text",
					token: "Secret",
				},
				sensitive: ["pin"],
				formulas: [entry],
			},
		},
		repositories: { Items: { entity: "Item", actions: ["findById"] } },
		...more,
	}) as unknown as Spec;

/** The spec expanded with `formula` beside the standard ones, and what is wrong with it. */
function read(spec: Spec, ...formulas: AnyFormula[]) {
	const draft = {
		spec: spec as unknown as Record<string, unknown>,
		set: () => {},
	};
	const catalog = formulaCatalogOf(...new Set([searchable, ...formulas]));
	expandFormulas(draft, {}, catalog);
	return {
		issues: withFormulaIssues(draft.spec, []),
		warnings: formulaWarningsOf(draft.spec, {}),
	};
}

const issuesOf = (
	entry: unknown,
	formula: AnyFormula = searchable,
	more?: Record<string, unknown>,
) => read(specWith(entry, more), formula).issues;
const at = ({ path, code }: SpecIssue) => [path.join("."), code];
const fixed = (spec: Spec, issue: SpecIssue | undefined): Spec =>
	(issue?.fix?.ops ?? []).reduce<unknown>(
		(current, op) => applied(current, op),
		spec,
	) as Spec;

describe("what a formula requires, in afora.json", () => {
	test("is told at the entry, with a repair where there is one (#653)", () => {
		for (const [requires, said, repaired] of [
			[{ keys: { price: "money" } }, '"price" of kind money', true],
			[{ keys: { due: "dateTime" } }, '"due" of kind dateTime', true],
			[{ keys: { title: "integer" } }, "it is of kind text", false],
			[{ plugins: ["ownable"] }, 'plugin "ownable"', true],
			[{ plugins: ["custom"] }, 'plugin "custom"', false],
			[{ unique: ["title"] }, '"title" to be unique', true],
			[{ unique: ["nothing"] }, '"nothing" to be unique', false],
		] as const) {
			const needy = formulaOf("needy", { requires } as never) as AnyFormula;
			const [issue, ...others] = issuesOf("needy", needy);
			expect(others).toEqual([]);
			expect(at(issue as SpecIssue)).toEqual([
				"entities.Item.formulas.0",
				"formula_requirement_missing",
			]);
			expect(issue?.message).toContain(said);
			expect([said, issue?.fix?.safety]).toEqual([
				said,
				repaired ? "review" : undefined,
			]);
			if (repaired) {
				expect(read(fixed(specWith("needy"), issue), needy).issues).toEqual([]);
			}
		}
	});

	test("of a repository is told at the repository (#653)", () => {
		const kept = formulaOf("kept", { requires: { deletion: "soft" } });
		const [issue, ...others] = issuesOf("kept", kept);
		expect(others).toEqual([]);
		expect(at(issue as SpecIssue)).toEqual([
			"repositories.Items",
			"formula_requirement_missing",
		]);
		expect(read(fixed(specWith("kept"), issue), kept).issues).toEqual([]);

		const tenanted = formulaOf("tenanted", { requires: { tenant: true } });
		expect(issuesOf("tenanted", tenanted).map(at)).toEqual([
			["repositories.Items", "formula_requirement_missing"],
		]);
		expect(
			issuesOf("tenanted", tenanted, {
				repositories: {
					Items: {
						entity: "Item",
						actions: ["findById"],
						scope: { key: "title", context: "tenant" },
					},
				},
			}),
		).toEqual([]);
	});
});

test("an option that names a key is told at the option (#653)", () => {
	const wrong = (keys: unknown) => issuesOf({ use: "searchable", keys });
	expect(wrong(["title"])).toEqual([]);
	const [missing] = wrong(["titel"]);
	expect(at(missing as SpecIssue)).toEqual([
		"entities.Item.formulas.0.keys",
		"invalid_formula_option",
	]);
	expect(missing?.suggestion).toBe("title");
	expect(wrong(["stock"])[0]?.message).toContain("is of kind integer");
	expect(wrong("title").map(at)).toEqual([
		["entities.Item.formulas.0.keys", "invalid_formula_option"],
	]);
});

test("a sensitive key a formula does not declare is refused (#653)", () => {
	expect(issuesOf({ use: "searchable", keys: ["pin"] }).map(at)).toEqual([
		["entities.Item.formulas.0", "formula_sensitive_key"],
	]);
	const told = formulaOf("told", {
		sensitive: { pin: "Finds an item by its pin." },
		indexes: { byPin: { where: ["pin"] } },
	});
	expect(issuesOf("told", told)).toEqual([]);
});

test("a repair writes a field and a plugin the spec takes (#653)", () => {
	const spec = specWith("needy") as unknown as {
		entities: { Item: Record<string, unknown> };
	};
	for (const requires of [
		{ keys: { price: "money" } },
		{ keys: { due: "dateTime" } },
		{ keys: { mail: "email" } },
		{ keys: { sent: "boolean" } },
		{ keys: { rate: "number" } },
		{ plugins: ["ownable"] },
		{ unique: ["title"] },
	]) {
		const needy = formulaOf("needy", { requires } as never) as AnyFormula;
		const [issue] = issuesOf("needy", needy);
		const { formulas: _, ...Item } = (
			fixed(spec as unknown as Spec, issue) as unknown as typeof spec
		).entities.Item;
		expect(
			validateSpec({ ...spec, entities: { Item } } as unknown as Spec),
		).toEqual([]);
	}
});

test("a key of the identity cannot be required, and has no repair (#653)", () => {
	const needy = formulaOf("needy", { requires: { unique: ["id"] } });
	const [issue, ...others] = issuesOf("needy", needy);
	expect(others).toEqual([]);
	expect(at(issue as SpecIssue)).toEqual([
		"entities.Item.formulas",
		"invalid_formula",
	]);
	expect(issue?.message).toContain("key of the identity");
	expect(issue?.fix).toBeUndefined();
});

test("a view of a formula that shows a sensitive key is refused (#653)", () => {
	const viewing = (field: string) =>
		formulaOf("viewing", {
			views: {
				card: (entity) =>
					viewOf(entity as never, { hash: field } as never) as never,
			},
		});
	expect(issuesOf("viewing", viewing("$.pin")).map(at)).toEqual([
		["entities.Item.formulas.0", "formula_sensitive_key"],
	]);
	expect(issuesOf("viewing", viewing("$.title"))).toEqual([]);
	expect(
		read(specWith("viewing"), viewing("$.token")).warnings.map(at),
	).toEqual([["entities.Item.formulas.0", "formula_key_unchecked"]]);
});

test("a use case that lets in who another formula does not needs an entry of the resource (#653)", () => {
	const guarded = formulaOf("guarded", {
		operations: { list: { access: { scopes: ["admin"] } } },
	});
	const listed = formulaOf("listed", {
		useCases: {
			listByTitle: {
				plugin: "list",
				options: { where: ["title"] },
				route: { method: "get", path: "/by-title" },
				access: { public: true },
			},
		},
	});
	const issuesWith = (access?: object) => {
		const spec = specWith("guarded", {
			repositories: {
				Items: { entity: "Item", actions: ["findById", "findPage"] },
			},
			commands: {
				Desk: {
					resources: { Items: { path: "/items", actions: ["get"], access } },
				},
			},
		});
		(
			spec as unknown as { entities: { Item: { formulas: unknown[] } } }
		).entities.Item.formulas.push("listed");
		return read(spec, guarded, listed).issues;
	};
	const [issue, ...others] = issuesWith();
	expect(others).toEqual([]);
	expect(at(issue as SpecIssue)).toEqual([
		"commands.Desk.resources.Items",
		"formula_conflict",
	]);
	expect(issue?.message).toContain('an entry for "listByTitle"');
	expect(
		issuesWith({ listByTitle: { scopes: ["admin"] } }).map(({ code }) => code),
	).not.toContain("formula_conflict");
});

describe("an opaque key", () => {
	test("a part uses is a warning, once: it may be sensitive (#653)", () => {
		const uses = formulaOf("uses", {
			indexes: {
				a: { where: ["token"] },
				b: { where: ["title", "token"] },
			},
		});
		expect(read(specWith("uses"), uses).warnings.map(at)).toEqual([
			["entities.Item.formulas.0", "formula_key_unchecked"],
		]);
	});

	test("whose kind a formula reads is refused (#653)", () => {
		const reads = formulaOf("reads", {
			give: (model) =>
				model.keys.token?.kind === "text"
					? { indexes: { byToken: { where: ["token"] } } }
					: {},
		});
		const [issue, ...others] = issuesOf("reads", reads);
		expect(others).toEqual([]);
		expect(at(issue as SpecIssue)).toEqual([
			"entities.Item.formulas.0",
			"formula_opaque_key",
		]);
		expect(issue?.message).toContain('"token"');
	});

	test("a formula requires, or an option names, is a warning (#653)", () => {
		const needy = formulaOf("needy", { requires: { keys: { token: "text" } } });
		const { issues, warnings } = read(specWith("needy"), needy);
		expect(issues).toEqual([]);
		expect(warnings.map(at)).toEqual([
			["entities.Item.formulas.0", "formula_key_unchecked"],
		]);
		expect(warnings[0]?.message).toContain('"token"');
	});
});
