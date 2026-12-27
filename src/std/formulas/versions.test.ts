import { describe, expect, test } from "bun:test";
import {
	type FormulaCatalogEntry,
	type FormulaEntry,
	formulaChangesOf,
	formulaEntriesOf,
	formulaOf,
	stdFormulaEntriesOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	recordOf,
	recordPluginOf,
	repositoryOf,
	resourceOf,
} from "../../index";
import { formulaVersionProblemOf } from "./changes";
import released from "./std-entries.fixtures.json";
import { Ratings, RatingsBefore } from "./versions.fixtures";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const provider = inMemoryProvider();
const itemsWith = (formulas: readonly FormulaEntry[], store = provider) =>
	repositoryOf({
		entity: class Item extends entityOf(Fields, { name: "Item", formulas }) {},
		actions: ["create", "findById", "findMany", "update"],
		provider: store,
	} as never) as unknown as {
		readonly entity: new (value: unknown) => object;
		create(entity: object): Promise<unknown>;
		findMany(): Promise<unknown>;
	};

describe("rows stored under an earlier version of a formula", () => {
	const Before = itemsWith([RatingsBefore.context.rated]);
	const After = itemsWith([Ratings.context.rated]);

	test("are read under the next one: a key renamed, one dropped, one filled (#689)", async () => {
		const at = "2026-01-02T03:04:05.000Z";
		const old = new Before.entity({ title: "A", ratedAt: at, note: "good" });
		const bare = new Before.entity({ title: "B", note: "no date" });
		await Before.create(old);
		await Before.create(bare);

		const read = (await After.findMany()) as unknown as {
			toJSON(): Record<string, unknown>;
		}[];
		const rows = read.map((item) => item.toJSON());
		expect(rows.map(({ title }) => title).sort()).toEqual(["A", "B"]);
		const found = rows.find(({ title }) => title === "A");
		expect(found).toMatchObject({ scoredAt: at, level: 1 });
		expect(rows.some((row) => "note" in row || "ratedAt" in row)).toBe(false);
	});

	test("are rewritten by app.migrate, which removes a dropped key only when asked (#689)", async () => {
		const store = inMemoryProvider();
		const Old = itemsWith([RatingsBefore.context.rated], store);
		const New = itemsWith([Ratings.context.rated], store);
		await Old.create(new Old.entity({ title: "A", note: "good" }));
		const app = applicationOf({
			name: "ratings",
			entities: { Item: New.entity },
			repositories: { Items: New },
			commands: {
				Desk: commandOf({
					name: "Desk",
					useCases: resourceOf(
						New as never,
						{
							path: "/items",
							actions: ["get"],
							access: { public: true },
						} as never,
					),
				} as never),
			},
		} as never) as unknown as {
			migrate(options: object): Promise<{
				entities: Record<string, Record<string, unknown>>;
			}>;
		};
		const kept = await app.migrate({ mode: "apply" });
		expect(kept.entities.Item).toMatchObject({
			upgraded: 1,
			removedKeys: ["note"],
			invalid: [],
		});
		await app.migrate({ mode: "apply", destructive: true });
		const again = await app.migrate({ mode: "check" });
		expect(again.entities.Item).toMatchObject({ upToDate: 1, removedKeys: [] });
	});

	test("go through the upgrade of the formula, whatever its version was (#689)", async () => {
		const pluginOf = (type: "text" | "integer") =>
			recordPluginOf(
				"sized",
				class extends recordOf(
					blueprintOf((ctx) => ({ size: ctx[type] }) as never),
				) {},
			);
		const store = inMemoryProvider();
		const Old = itemsWith(
			[formulaOf("sized", { plugins: [pluginOf("text")] })],
			store,
		);
		const New = itemsWith(
			[
				formulaOf("sized", {
					version: "2.0.0",
					plugins: [pluginOf("integer")],
					upgrade: (row) => ({ ...row, size: Number(row.size) }),
				}),
			],
			store,
		);
		await Old.create(new Old.entity({ title: "A", size: "7" }));
		await New.create(new New.entity({ title: "B", size: 8 }));
		const read = (await New.findMany()) as unknown as {
			readonly size: number;
		}[];
		expect(read.map(({ size }) => size).sort()).toEqual([7, 8]);
	});

	test("a formula cannot drop a key it gives, nor take an upgrade that is not a function (#689)", () => {
		const plugins = Ratings.formulas.rated.plugins;
		expect(() => formulaOf("rated", { plugins, drops: ["level"] })).toThrow(
			'drops names "level", which it still gives',
		);
		expect(() => formulaOf("rated", { upgrade: 1 as never })).toThrow(
			"upgrade must be a function",
		);
	});
});

const [before] = formulaEntriesOf(RatingsBefore, { export: "Ratings" });
const [after] = formulaEntriesOf(Ratings, { export: "Ratings" });
const old = before as FormulaCatalogEntry;
const next = after as FormulaCatalogEntry;

describe("formulaChangesOf", () => {
	test("tells each change, whether it breaks, and nothing of a description (#689)", () => {
		const lines = formulaChangesOf(old, next).map(
			({ kind, name, change, breaking }) =>
				`${change} ${kind} ${name}${breaking ? "!" : ""}`,
		);
		expect(lines).toEqual([
			"renamed key scoredAt!",
			"removed key note!",
			"added key level!",
			"changed useCase rate!",
			"changed useCase rate!",
			"added operation create!",
			"removed index byRating!",
			"added index byScore",
		]);
		expect(formulaChangesOf(old, { ...old, description: "Other" })).toEqual([]);
	});

	test("compares events by name and by when they are raised (#689)", () => {
		const raising = (events: object) =>
			({ ...old, gives: { ...old.gives, events } }) as FormulaCatalogEntry;
		expect(
			formulaChangesOf(
				raising({ onCreate: ["asked", "seen"] }),
				raising({ onCreate: ["requested"], onUpdate: ["seen"] }),
			).map(
				({ change, kind, name, breaking }) =>
					`${change} ${kind} ${name}${breaking ? "!" : ""}`,
			),
		).toEqual([
			"removed event asked!",
			"added event requested",
			"changed event seen!",
		]);
	});

	test("says which rows would not be read without what the formula ships (#689)", () => {
		const { drops: _, ...bare } = next;
		expect(formulaVersionProblemOf(old, bare)).toContain(
			'a row that has "note" is refused: name it in "drops"',
		);
		expect(formulaVersionProblemOf(old, next)).toBeUndefined();
	});

	test("a breaking change takes a major version, and any change a higher one (#689)", () => {
		expect(formulaVersionProblemOf(old, { ...next, version: "1.1.0" })).toMatch(
			/^1\.1\.0 breaks what 1\.0\.0 gave, which takes a major version: key scoredAt/,
		);
		const added = {
			...old,
			gives: {
				...old.gives,
				indexes: { ...old.gives?.indexes, byNote: { where: ["note"] } },
			},
		};
		expect(formulaVersionProblemOf(old, added)).toContain(
			"it changed and its version is still 1.0.0",
		);
		expect(
			formulaVersionProblemOf(old, { ...added, version: "1.1.0" }),
		).toBeUndefined();
		expect(formulaVersionProblemOf(old, { ...old, version: "0.9.0" })).toBe(
			"its version went down, from 1.0.0 to 0.9.0",
		);
	});
});

// The version of a standard formula is its own, not that of @afora/core. When
// this fails, raise the version of the formula as it says; the fixture is
// written again when a version of @afora/core is released.
test("the version of each standard formula tells what changed since the last release (#689)", () => {
	const now = stdFormulaEntriesOf();
	for (const entry of released as unknown as FormulaCatalogEntry[]) {
		const current = now.find(({ name }) => name === entry.name);
		expect([entry.name, current === undefined]).toEqual([entry.name, false]);
		expect([
			entry.name,
			formulaVersionProblemOf(entry, current as FormulaCatalogEntry),
		]).toEqual([entry.name, undefined]);
	}
});
