import { describe, expect, it, test } from "bun:test";
import {
	type AnyFormula,
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "../experimental";
import {
	blueprintBuilderOf,
	blueprintOf,
	entityOf,
	eventOf,
	useCasePluginOf,
} from "../index";
import {
	markReviewed,
	Requests,
	Reviews,
} from "../std/formulas/entries.fixtures";
import { Ratings, RatingsBefore } from "../std/formulas/versions.fixtures";
import {
	type FormulaContractCase,
	type FormulaContractOptions,
	formulaContract,
} from "./formula-contract";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const onTitle: FormulaContractCase = {
	entity: (formulas) => entityOf(Fields, { name: "Post", formulas }),
};
const cases = { reviewable: { ...onTitle, options: { by: "title" } } };
const entries = JSON.parse(
	JSON.stringify(formulaEntriesOf(Reviews, { export: "Reviews" })),
);

// The contract itself, on a catalog that keeps it.
formulaContract({ describe, it, expect }, Reviews, { entries, cases });

/** The failures of the contract, each with the name of its case. */
async function failuresOf(
	catalog: Parameters<typeof formulaContract>[1],
	options: FormulaContractOptions,
): Promise<string[]> {
	const found: string[] = [];
	const waiting: (() => Promise<void>)[] = [];
	formulaContract(
		{
			describe: (_name, body) => body(),
			it: (name, body) =>
				void waiting.push(async () => {
					try {
						await body();
					} catch (error) {
						found.push(`${name}: ${(error as Error).message}`);
					}
				}),
			expect,
		},
		catalog,
		options,
	);
	for (const run of waiting) await run();
	return found;
}

const contractOf = (formula: AnyFormula, given = onTitle) => {
	const catalog = formulaCatalogOf(formula);
	return failuresOf(catalog, {
		entries: formulaEntriesOf(catalog, { export: "Formulas" }),
		cases: { [formula.name]: given },
	});
};

describe("formulaContract", () => {
	test("takes a formula whose every use case has its own access (#654)", async () => {
		const [reviewable] = Reviews.list as readonly AnyFormula[];
		expect(
			await contractOf(
				formulaOf("open", {
					plugins: reviewable?.plugins ?? [],
					useCases: {
						review: { plugin: markReviewed, access: { public: true } },
					},
				}),
			),
		).toEqual([]);
	});

	test("takes a formula whose use case holds a row until the transaction ends (#656)", async () => {
		const hold = useCasePluginOf("hold", {
			requires: { actions: ["findById"] },
			compile: (target, options) => ({
				...options,
				name: (options.name as string | undefined) ?? "HoldPost",
				blueprint: blueprintBuilderOf()(() => ({
					id: target.field("id").field,
				})),
				response: blueprintBuilderOf()(() => ({
					id: target.field("id").field,
				})),
				dependencies: { repository: target.repository },
				steps: [
					{
						find: "repository.findById",
						args: ["$input.id"],
						lock: true,
						as: "item",
					},
					{ return: { id: "$item.id" } },
				],
			}),
		});
		expect(
			await contractOf(
				formulaOf("held", { useCases: { hold: { plugin: hold } } }),
			),
		).toEqual([]);
	});

	test("catches a package.json that differs from the code, and says where (#654)", async () => {
		const edited = (edit: (entry: Record<string, unknown>) => void) => {
			const copy = structuredClone(entries);
			edit(copy[0]);
			return failuresOf(Reviews, { entries: copy, cases });
		};
		for (const [edit, message] of [
			[
				(entry) => {
					entry.version = "1.1.0";
				},
				'says "1.1.0" in "version" of the formula "reviewable", and the code "1.2.0"',
			],
			[
				(entry) => {
					entry.requires = { keys: { title: "email" } };
				},
				'in "requires.keys.title"',
			],
			[
				(entry) => {
					delete entry.useCasePlugins;
				},
				'says nothing in "useCasePlugins"',
			],
			[
				(entry) => {
					entry.name = "other";
				},
				'does not list the formula "reviewable"',
			],
		] as [(entry: Record<string, unknown>) => void, string][]) {
			const failures = await edited(edit);
			expect(failures).toHaveLength(1);
			expect(failures[0]).toContain(message);
		}
		expect(
			await failuresOf(Reviews, { entries: undefined, cases }),
		).toHaveLength(1);
		expect(
			(
				await failuresOf(Reviews, { entries: [...entries, ...entries], cases })
			)[0],
		).toContain("lists a formula twice");
	});

	test("asks for a case of each formula, and one that fits it (#654)", async () => {
		const none = await failuresOf(Reviews, { entries, cases: {} });
		expect(none.join("\n")).toContain("cases.reviewable");
		const unfit = await contractOf(
			formulaOf("priced", { requires: { keys: { price: "money" } } }),
		);
		expect(unfit.join("\n")).toContain(
			"it must have what the formula requires",
		);
	});

	test("catches a use case plugin that drops the name, the route or the access (#654)", async () => {
		const fields = blueprintBuilderOf();
		const dropping = (...dropped: string[]) =>
			contractOf(
				formulaOf("counted", {
					useCases: {
						count: {
							plugin: useCasePluginOf("countAll", {
								requires: { actions: ["count"] },
								compile: (target, options) => ({
									name: `CountAll${target.entityName}`,
									...Object.fromEntries(
										Object.entries(options).filter(
											([key]) => !dropped.includes(key),
										),
									),
									blueprint: fields(() => ({})),
									response: fields(() => ({ n: target.field("title").field })),
									dependencies: { repository: target.repository },
									steps: [{ return: { n: "x" } }],
								}),
							}),
							route: { method: "get", path: "/count" },
						},
					},
				}),
			);
		expect(await dropping()).toEqual([]);
		for (const [option, what] of [
			["name", "the name"],
			["route", "the path"],
			["access", "the access"],
		] as const) {
			expect((await dropping(option)).join("\n")).toContain(`with ${what} `);
		}
	});

	test("covers what a formula requires of a repository, and one that gives only indexes (#654)", async () => {
		expect(
			await contractOf(
				formulaOf("kept", {
					requires: { deletion: "soft" },
					useCases: {
						bring: {
							plugin: "restore",
							route: { method: "post", path: "/{id}/bring" },
						},
					},
				}),
			),
		).toEqual([]);
		expect(
			await contractOf(
				formulaOf("dated", { indexes: { byDate: { where: ["createdAt"] } } }),
			),
		).toEqual([]);
	});

	test("refuses to run without a catalog or cases (#654)", () => {
		const runner = { describe, it, expect };
		expect(() =>
			formulaContract(runner, { list: [], context: {} }, { entries, cases }),
		).toThrow("one formula at least");
		expect(() =>
			formulaContract(runner, Reviews, { entries } as never),
		).toThrow("options.cases");
	});

	test("takes one with events, jobs, subscriptions, views and a use case made as list (#654)", async () => {
		expect(
			await failuresOf(Requests, {
				entries: JSON.parse(
					JSON.stringify(formulaEntriesOf(Requests, { export: "Requests" })),
				),
				cases: { requestable: { ...onTitle, options: { attempts: 3 } } },
			}),
		).toEqual([]);
	});

	test("catches a use case with the name of a standard operation (#654)", async () => {
		const top = (options: Readonly<Record<string, unknown>>) =>
			contractOf(
				formulaOf("top", {
					useCases: {
						top: {
							plugin: "list",
							options,
							route: { method: "get", path: "/top" },
						},
					},
				}),
			);
		expect(await top({})).toEqual([]);
		expect((await top({ name: "ListPost" })).join("\n")).toContain(
			'"top" makes the use case "ListPost", the name "list" of the same resource has',
		);
	});

	test("events are told by name: they need what is required, and are the same for every entity (#654)", async () => {
		const named = formulaOf("named", {
			events: (entity) => ({
				onCreate: eventOf(
					"title" in entity.prototype ? "titled" : "plain",
					entity,
				),
			}),
		});
		expect((await contractOf(named)).join("\n")).toContain(
			"the names of its events cannot depend on the entity",
		);
		const picky = formulaOf("picky", {
			events: () => {
				throw new Error("no title");
			},
		});
		expect(() =>
			formulaEntriesOf(formulaCatalogOf(picky), { export: "Formulas" }),
		).toThrow("its events cannot be made");
	});
});

describe("formulaContract, between two versions", () => {
	const previous = formulaEntriesOf(RatingsBefore, { export: "Ratings" });
	const failuresAt = (version: string, given = onTitle) => {
		const { plugins } = Ratings.formulas.rated;
		const { gives } = formulaEntriesOf(Ratings, { export: "Ratings" })[0] ?? {};
		const catalog = formulaCatalogOf(
			version === "2.0.0"
				? Ratings.formulas.rated
				: formulaOf("rated", {
						version,
						plugins,
						drops: ["note"],
						indexes: gives?.indexes as never,
					}),
		);
		return failuresOf(catalog, {
			entries: formulaEntriesOf(catalog, { export: "Ratings" }),
			previous,
			cases: { rated: given },
		});
	};

	test("refuses a breaking change in a minor, and takes it in a major (#689)", async () => {
		const [failure, ...more] = await failuresAt("1.1.0");
		expect(more).toEqual([]);
		expect(failure).toContain("1.1.0 breaks what 1.0.0 gave");
		expect(failure).toContain("useCase rate: is gone");
		expect(await failuresAt("2.0.0")).toEqual([]);
	});

	test("reads the rows of its case, stored by earlier versions (#689)", async () => {
		const at = "2026-01-02T03:04:05.000Z";
		const rows = [{ title: "A", ratedAt: at, note: "good" }, { title: "B" }];
		expect(await failuresAt("2.0.0", { ...onTitle, rows })).toEqual([]);
		const [failure] = await failuresAt("2.0.0", {
			...onTitle,
			rows: [{ title: "A", ratedAt: 1 }],
		});
		expect(failure).toContain("scoredAt");
	});

	test("refuses an upgrade that changes a row in shape already (#689)", async () => {
		const failures = await contractOf(
			formulaOf("counted", {
				upgrade: (row) => ({ ...row, title: `${row.title}!` }),
			}),
			{ ...onTitle, rows: [{ title: "A" }] },
		);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("changes a row that is in shape already");
	});
});
