import { describe, expect, test } from "bun:test";
import {
	type AnyFormula,
	FormulaRequirementMissing,
	FormulaSensitiveKey,
	formulaCatalogOf,
	formulaOf,
	formulaPlanOf,
	InvalidFormula,
	InvalidFormulaOption,
	OpaqueFormulaKey,
	opaqueFormulaKey,
} from "../../experimental";
import {
	Authenticatable,
	applicationOf,
	blueprintOf,
	commandOf,
	entityBuilderOf,
	entityOf,
	Id,
	inMemoryProvider,
	Ownable,
	Publishable,
	repositoryOf,
	resourceOf,
	Text,
	viewOf,
} from "../../index";

const Fields = blueprintOf((ctx) => ({
	title: ctx.text,
	code: ctx.optional.text,
	contact: ctx.email,
	stock: ctx.integer,
	price: ctx.money({ currency: "BRL" }),
	secret: ctx.text,
	createdOn: ctx.date,
}));
const options = {
	name: "Item",
	unique: ["contact"],
	sensitive: ["secret"],
	change: ["title"],
} as const;
const entityWith = (...formulas: AnyFormula[]) =>
	class extends entityOf(Fields, { ...options, formulas }) {};
const thrown = (run: () => unknown): Error => {
	try {
		run();
	} catch (error) {
		return error as Error;
	}
	throw new Error("Expected it to throw");
};

const thrownOrNot = (run: () => unknown): unknown => {
	try {
		return void run();
	} catch (error) {
		return error;
	}
};

describe("requires", () => {
	test("an entity that has it all is declared (#653)", () => {
		const fits = formulaOf("fits", {
			plugins: [Publishable],
			requires: {
				keys: {
					price: "money",
					stock: "number",
					contact: "text",
					publishedAt: "dateTime",
				},
				plugins: ["publishable"],
				unique: ["contact"],
			},
		});
		expect(() => entityWith(fits)).not.toThrow();
	});

	test("what the entity lacks is refused, naming the formula, the entity and the requirement (#653)", () => {
		for (const [requires, requirement, said] of [
			[
				{ keys: { cost: "money" } },
				{ kind: "key", name: "cost", takes: "money" },
				'a key "cost" of kind money',
			],
			[
				{ keys: { title: "integer" } },
				{ kind: "key", name: "title", takes: "integer", found: "text" },
				"it is of kind text",
			],
			[
				{ plugins: ["ownable"] },
				{ kind: "plugin", name: "ownable" },
				'the record plugin "ownable"',
			],
			[
				{ unique: ["title"] },
				{ kind: "unique", name: "title" },
				'"title" to be unique',
			],
		] as const) {
			const error = thrown(() =>
				entityWith(formulaOf("needy", { requires } as never)),
			);
			expect(error).toBeInstanceOf(FormulaRequirementMissing);
			expect((error as never as { details: unknown }).details).toEqual({
				formula: "needy",
				entity: "Item",
				requirement,
			} as never);
			expect(error.message).toContain('"needy"');
			expect(error.message).toContain('"Item"');
			expect(error.message).toContain(said);
		}
	});

	test("the tenant and the deletion are asked of the repository (#653)", () => {
		const Tenanted = formulaOf("tenanted", { requires: { tenant: true } });
		const Kept = formulaOf("kept", { requires: { deletion: "soft" } });
		const actions = ["findById", "delete"] as const;
		const Scoped = entityWith(Tenanted);
		const error = thrown(() => repositoryOf({ entity: Scoped, actions }));
		expect(error).toBeInstanceOf(FormulaRequirementMissing);
		expect(error.message).toContain("scope");
		expect(() =>
			repositoryOf({
				entity: Scoped,
				actions,
				scope: { key: "title", context: "tenant" },
			}),
		).not.toThrow();
		const Soft = entityWith(Kept);
		expect(
			thrown(() => repositoryOf({ entity: Soft, actions })).message,
		).toContain('deletion: "soft"');
		expect(() =>
			repositoryOf({ entity: Soft, actions, deletion: "soft" }),
		).not.toThrow();
	});

	test("a key of the identity is not one to require, and the message says so (#653)", () => {
		for (const requires of [
			{ keys: { createdAt: "dateTime" } },
			{ unique: ["id"] },
		]) {
			const error = thrown(() =>
				entityWith(formulaOf("needy", { requires } as never)),
			);
			expect(error).toBeInstanceOf(InvalidFormula);
			expect(error.message).toContain("identity");
			expect(error.message).not.toContain("does not have");
		}
	});

	test("a requirement that cannot be one is refused at the formula (#653)", () => {
		for (const requires of [
			[],
			{ keys: { a: "colour" } },
			{ plugins: "ownable" },
			{ unique: [1] },
			{ tenant: false },
			{ deletion: "hard" },
			{ roles: ["admin"] },
		]) {
			expect(() => formulaOf("odd", { requires } as never)).toThrow(
				InvalidFormula,
			);
		}
	});
});

const Formulas = formulaCatalogOf(
	formulaOf("searchable", {
		options: {
			keys: { type: "keys", kinds: ["text"] },
			first: { type: "key", kinds: ["integer", "date"], optional: true },
		},
		give: (_model, { keys, first }) => ({
			indexes: Object.fromEntries(
				keys.map((key) => [
					`by_${key}`,
					{ where: [key], ...(first === undefined ? {} : { orderBy: first }) },
				]),
			),
		}),
	}),
	formulaOf("plain", {}),
);
const { searchable } = Formulas.context;

describe("options that name keys", () => {
	const withUse = (use: ReturnType<typeof searchable>) =>
		class extends entityOf(Fields, { ...options, formulas: [use] }) {};

	test("take keys of the entity, of a kind the formula takes (#653)", () => {
		const Item = withUse(
			searchable({ keys: ["title", "contact"], first: "stock" }),
		);
		expect(
			formulaPlanOf(Item)?.parts.map(({ name, value }) => [name, value]),
		).toEqual([
			["by_title", { where: ["title"], orderBy: "stock" }],
			["by_contact", { where: ["contact"], orderBy: "stock" }],
		] as never);
	});

	test("refuse a key that is missing, of another kind, or not of the entity itself (#653)", () => {
		for (const [use, said] of [
			[{ keys: ["titel"] }, '"titel" is not a key'],
			[{ keys: ["stock"] }, '"stock" is of kind integer, and it takes text'],
			[{ keys: ["createdOn"] }, "is of kind date"],
			[{ keys: [] }, "a list of names of keys"],
			[{ keys: ["title", "title"] }, "a list of names of keys"],
			[{ keys: "title" }, "a list of names of keys"],
			[{ keys: ["title"], first: ["stock"] }, "the name of a key"],
			[{ keys: ["id"] }, '"id" is not a key'],
		] as const) {
			const error = thrown(() => withUse(searchable(use as never)));
			expect(error).toBeInstanceOf(InvalidFormulaOption);
			expect(error.message).toContain(said);
		}
		const own = thrown(
			() =>
				class extends entityOf(Fields, {
					...options,
					plugins: (ctx) => [ctx.publishable],
					formulas: [searchable({ keys: ["title"], first: "publishedAt" })],
				}) {},
		);
		expect(own.message).toContain('the record plugin "publishable" adds');
	});

	test("are checked by TypeScript in the context of a builder (#653)", () => {
		const itemOf = entityBuilderOf({
			identity: blueprintOf((ctx) => ({
				id: Id,
				createdAt: ctx.dateTime,
				updatedAt: ctx.optional.dateTime,
				deletedAt: ctx.optional.dateTime,
			})) as never,
			generateId: () => crypto.randomUUID(),
			now: () => new Date().toISOString(),
			formulas: Formulas,
		});
		const right = () =>
			itemOf(Fields, {
				...options,
				formulas: (ctx) => [
					ctx.searchable({ keys: ["title", "code"], first: "stock" }),
					ctx.plain,
				],
			});
		expect(right).not.toThrow();
		const wrong = () => [
			itemOf(Fields, {
				...options,
				// @ts-expect-error no such key
				formulas: (ctx) => [ctx.searchable({ keys: ["titel"] })],
			}),
			itemOf(Fields, {
				...options,
				// @ts-expect-error a number, where it takes texts
				formulas: (ctx) => [ctx.searchable({ keys: ["stock"] })],
			}),
			itemOf(Fields, {
				...options,
				// @ts-expect-error it is required
				formulas: (ctx) => [ctx.searchable({})],
			}),
		];
		expect(wrong).toThrow(InvalidFormulaOption);
	});
});

describe("a formula that adapts", () => {
	test("gives different parts to two entities, and describe() shows each (#653)", () => {
		const removable = formulaOf("removable", {
			give: (model) => ({
				operations: {
					delete: model.has("ownable")
						? { owner: { context: "actorId" } }
						: { access: { scopes: ["admin"] } },
				},
			}),
		});
		const Small = blueprintOf((ctx) => ({ title: ctx.text }));
		class Mine extends entityOf(Small, {
			name: "Mine",
			plugins: [Ownable],
			formulas: [removable],
		}) {}
		class Shared extends entityOf(Small, {
			name: "Shared",
			formulas: [removable],
		}) {}
		const actions = ["findById", "delete"] as const;
		const provider = inMemoryProvider();
		const Mines = repositoryOf({ entity: Mine, actions, provider });
		const Shareds = repositoryOf({ entity: Shared, actions, provider });
		const { entities, useCases } = applicationOf({
			name: "app",
			entities: { Mine, Shared },
			repositories: { Mines, Shareds },
			commands: {
				A: commandOf({
					name: "A",
					useCases: resourceOf(Mines, { path: "/mines", actions: ["delete"] }),
				}),
				B: commandOf({
					name: "B",
					useCases: resourceOf(Shareds, {
						path: "/shared",
						actions: ["delete"],
					}),
				}),
			},
		}).describe();
		expect(entities.Mine?.formulas?.[0]?.operations).toEqual({
			delete: { owner: { context: "actorId" } },
		});
		expect(entities.Shared?.formulas?.[0]?.operations).toEqual({
			delete: { access: { scopes: ["admin"] } },
		});
		expect(useCases.DeleteShared?.access).toEqual({ scopes: ["admin"] });
		expect(useCases.DeleteMine?.access).toBeUndefined();
	});
});

describe("a sensitive key", () => {
	const refused = (formula: AnyFormula) => {
		const error = thrown(() => entityWith(formula));
		expect(error).toBeInstanceOf(FormulaSensitiveKey);
		expect(error.message).toContain('"secret"');
		return error.message;
	};

	test("is refused in an option, an index and what a use case is given (#653)", () => {
		expect(refused(searchable({ keys: ["secret"] }) as never)).toContain(
			"option",
		);
		refused(formulaOf("a", { indexes: { bySecret: { where: ["secret"] } } }));
		refused(
			formulaOf("b", {
				indexes: { x: { where: ["title"], orderBy: "secret" } },
			}),
		);
		refused(formulaOf("c", { operations: { list: { where: ["secret"] } } }));
		refused(
			formulaOf("d", {
				useCases: {
					find: {
						plugin: "list",
						options: { set: { a: "$item.secret" } },
					},
				},
			}),
		);
		refused(
			formulaOf("e", {
				useCases: {
					show: {
						plugin: "get",
						options: { response: blueprintOf((ctx) => ({ secret: ctx.text })) },
					},
				},
			}),
		);
		refused(
			formulaOf("f", {
				useCases: { publish: { plugin: "publish" } },
				jobs: {
					nightly: { run: "publish", input: { a: "$x.secret" } } as never,
				},
			}),
		);
	});

	test("is not used by the words that describe a use case, nor by who may call it (#653)", () => {
		const worded = formulaOf("worded", {
			useCases: {
				find: {
					plugin: "list",
					access: { scopes: ["secret"] },
					options: { description: "secret", tags: ["secret"] },
				},
			},
			operations: {
				list: { access: { scopes: ["secret"] }, tags: ["secret"] },
			},
		});
		expect(() => entityWith(worded)).not.toThrow();
	});

	test("named as an option is not used by the option (#653)", () => {
		const Keyed = blueprintOf((ctx) => ({
			title: ctx.text,
			key: ctx.text,
			token: ctx.text,
			path: ctx.text,
			secret: ctx.text,
			plugin: ctx.text,
			context: ctx.text,
		}));
		const declared = (options: Record<string, unknown>) => () =>
			class extends entityOf(Keyed, {
				name: "Item",
				sensitive: ["key", "token", "path", "secret", "plugin", "context"],
				formulas: [
					formulaOf("grammar", {
						useCases: {
							find: {
								plugin: "list",
								route: { method: "get", path: "/{path}" },
								options,
							},
						},
						operations: { list: options },
					}),
				],
			}) {};
		for (const options of [
			{ orderBy: [{ key: "title" }] },
			{ owner: { key: "title", context: "token" } },
			{ token: { secret: { env: "JWT_SECRET" }, scopesFrom: "title" } },
		]) {
			expect(declared(options)).not.toThrow();
		}
		for (const options of [
			{ values: { secret: "x" } },
			{ where: ["secret"] },
			{ orderBy: [{ key: "key" }] },
			{ owner: { key: "token", context: "userId" } },
			{ orderBy: [{ secret: "asc" }] },
			{ owner: { secret: "x", context: "userId" } },
			{ token: { secret: { env: "S" }, path: "x" } },
			{ token: { secret: { env: "S" }, claims: { a: "path" } } },
		]) {
			expect(declared(options)).toThrow(FormulaSensitiveKey);
		}
	});

	test("may be used by a formula that says why, which describe() shows (#653)", () => {
		const told = formulaOf("told", {
			sensitive: { secret: "Finds an item by its code.", other: "Not here." },
			indexes: { bySecret: { where: ["secret"] } },
		});
		expect(formulaPlanOf(entityWith(told))?.formulas).toEqual([
			{
				name: "told",
				version: "1.0.0",
				sensitive: { secret: "Finds an item by its code." },
			},
		]);
		for (const sensitive of [["secret"], { secret: "" }, { secret: 1 }]) {
			expect(() => formulaOf("odd", { sensitive } as never)).toThrow(
				InvalidFormula,
			);
		}
	});

	test("of a record plugin the formula applies counts (#653)", () => {
		const make = (more: object) => () =>
			entityWith(formulaOf("auth", { plugins: [Authenticatable], ...more }));
		expect(thrown(make({}))).toBeInstanceOf(FormulaSensitiveKey);
		expect(
			make({ sensitive: { password: "Signs a person in." } }),
		).not.toThrow();
	});

	test("in a view is refused by the application (#653)", () => {
		const viewing = (more: object) => {
			const Item = entityWith(
				formulaOf("viewing", {
					views: {
						card: () =>
							blueprintOf((ctx) => ({ title: ctx.text, secret: ctx.text })),
					},
					...more,
				}),
			);
			return () => applicationOf({ name: "app", entities: { Item } });
		};
		const error = thrown(viewing({}));
		expect(error).toBeInstanceOf(FormulaSensitiveKey);
		expect(viewing({ sensitive: { secret: "Shown." } })).not.toThrow();
	});

	test("under another name in a view is refused as well (#653)", () => {
		const renaming = (more: object) => () =>
			applicationOf({
				name: "app",
				entities: {
					Item: entityWith(
						formulaOf("renaming", {
							views: {
								card: (entity) =>
									viewOf(
										entity as never,
										{ hash: "$.secret" } as never,
									) as never,
							},
							...more,
						}),
					),
				},
			});
		expect(thrown(renaming({}))).toBeInstanceOf(FormulaSensitiveKey);
		expect(
			thrownOrNot(renaming({ sensitive: { secret: "Shown." } })),
		).not.toBeInstanceOf(FormulaSensitiveKey);
	});
});

describe("a key whose kind is not known, as an opaque one of a spec", () => {
	const Hidden = Text.with({});
	opaqueFormulaKey(Hidden);
	const declare = (formula: AnyFormula) =>
		class extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, hidden: Hidden })),
			{ name: "Item", formulas: [formula] },
		) {};

	test("is refused when give reads it, and only then (#653)", () => {
		const reads = formulaOf("reads", {
			give: (model) =>
				model.keys.hidden?.kind === "text"
					? { indexes: { byHidden: { where: ["hidden"] } } }
					: {},
		});
		const error = thrown(() => declare(reads));
		expect(error).toBeInstanceOf(OpaqueFormulaKey);
		expect(error.message).toContain('"hidden"');
		const other = formulaOf("other", {
			give: (model) =>
				model.keys.title?.kind === "text" && model.keys.hidden?.optional
					? {}
					: { indexes: { byTitle: { where: ["title"] } } },
		});
		expect(() => declare(other)).not.toThrow();
	});

	test("a requirement and an option of a kind are left for the class to check (#653)", () => {
		const Item = declare(
			formulaOf("r", { requires: { keys: { hidden: "money" } } }),
		);
		expect(formulaPlanOf(Item)?.unchecked).toEqual([
			{ formula: "r", key: "hidden" },
		]);
		const Other = declare(searchable({ keys: ["title", "hidden"] }) as never);
		expect(formulaPlanOf(Other)?.unchecked).toEqual([
			{ formula: "searchable", key: "hidden" },
		]);
	});

	test("one a part uses is left for the class to check, once: it may be sensitive (#653)", () => {
		const uses = formulaOf("uses", {
			requires: { keys: { hidden: "text" } },
			indexes: {
				byHidden: { where: ["hidden"] },
				byBoth: { where: ["title", "hidden"] },
			},
		});
		expect(formulaPlanOf(declare(uses))?.unchecked).toEqual([
			{ formula: "uses", key: "hidden" },
		]);
		const told = formulaOf("told", {
			sensitive: { hidden: "Finds an item." },
			indexes: { byHidden: { where: ["hidden"] } },
		});
		expect(formulaPlanOf(declare(told))?.unchecked).toBeUndefined();
	});
});
