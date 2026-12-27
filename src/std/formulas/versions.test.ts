import { describe, expect, test } from "bun:test";
import {
	aesGcmCipher,
	type FormulaCatalogEntry,
	type FormulaEntry,
	formulaCatalogOf,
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

	test("take no patch, which would write beside what the upgrade reads (#689)", () => {
		const Named = recordPluginOf(
			"named",
			class extends recordOf(
				blueprintOf((ctx) => ({ first: ctx.optional.text })),
				{ change: ["first"] },
			) {},
		);
		const upgraded = formulaOf("named", {
			version: "2.0.0",
			plugins: [Named],
			upgrade: ({ name, ...row }) =>
				name === undefined ? row : { ...row, first: name },
		});
		const over = (formula: FormulaEntry, action: string) =>
			repositoryOf({
				entity: class Item extends entityOf(Fields, {
					name: "Item",
					formulas: [formula],
				}) {},
				actions: ["findById", action],
			} as never);
		for (const action of ["patch", "patchMany"]) {
			expect(() => over(upgraded, action)).toThrow(/upgrade steps/);
			expect(() =>
				over(formulaOf("named", { plugins: [Named] }), action),
			).not.toThrow();
		}
	});

	test("the upgrade of a formula reads an encrypted key opened, and it stays encrypted (#689)", async () => {
		const store = inMemoryProvider();
		const cipher = aesGcmCipher({
			keys: { one: btoa("0123456789abcdef0123456789abcdef") },
			current: "one",
		} as never);
		const over = (formula: FormulaEntry, encrypted: string) => {
			class Client extends entityOf(Fields, {
				name: "Client",
				formulas: [formula],
				encrypted: [encrypted],
			} as never) {}
			return applicationOf({
				name: "clinic",
				provider: store,
				entities: { Client },
				repositories: {
					Clients: repositoryOf({
						entity: Client,
						actions: ["create", "findById"],
					} as never),
				},
				runtime: { cipher },
			} as never) as unknown as {
				readonly repositories: {
					readonly Clients: {
						create(value: object): Promise<{ readonly id: string }>;
						findById(id: string): Promise<{ readonly first: string }>;
					};
				};
			};
		};
		const pluginOf = (key: string) =>
			recordPluginOf(
				"named",
				class extends recordOf(
					blueprintOf((ctx) => ({ [key]: ctx.text }) as never),
				) {},
			);
		const Old = over(
			formulaOf("named", {
				plugins: [pluginOf("full")],
				sensitive: { full: "Who it is." },
			}),
			"full",
		);
		const New = over(
			formulaOf("named", {
				version: "2.0.0",
				plugins: [pluginOf("first")],
				sensitive: { first: "Who it is." },
				drops: ["full"],
				upgrade: ({ full, ...row }) =>
					full === undefined
						? row
						: { ...row, first: String(full).split(" ")[0] },
			}),
			"first",
		);
		const { id } = await Old.repositories.Clients.create({
			title: "t",
			full: "Ana Lima",
		});
		expect((await New.repositories.Clients.findById(id)).first).toBe("Ana");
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
			"changed plugin rated",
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

	/** `entry` after `edit`, which may write what no type allows. */
	const edited = (
		entry: FormulaCatalogEntry,
		// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
		edit: (entry: any) => void,
	): FormulaCatalogEntry => {
		const copy = structuredClone(entry);
		edit(copy);
		return copy;
	};
	const linesOf = (from: FormulaCatalogEntry, to: FormulaCatalogEntry) =>
		formulaChangesOf(from, to).map(
			({ kind, name, detail, breaking, unreadable }) =>
				`${kind} ${name}: ${detail}${breaking ? "!" : ""}${unreadable ? ` ROWS ${unreadable}` : ""}`,
		);

	test("tells the keys of a plugin named, or required by another (#689)", () => {
		for (const edit of [
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.recordPlugins.push("ownable"),
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => {
				entry.recordPlugins[0].requires = ["ownable"];
			},
		]) {
			const to = edited(old, edit);
			const lines = linesOf(old, to).join("\n");
			expect(lines).toContain("key ownerId: a required key!");
			expect(lines).toContain('ROWS a row without "ownerId" is refused');
			expect(lines).toContain("plugin ownable: added!");
			expect(formulaVersionProblemOf(old, to)).toContain("cannot be read");
		}
		const unknown = edited(old, (entry) => {
			entry.recordPlugins[0].requires = ["elsewhere"];
		});
		expect(linesOf(old, unknown)).toEqual([
			expect.stringMatching(/^plugin elsewhere: added! ROWS .*not told/),
		]);
	});

	test("a plugin of the package that another requires is told with it (#689)", () => {
		const Base = recordPluginOf(
			"based",
			class extends recordOf(blueprintOf((ctx) => ({ base: ctx.text }))) {},
		);
		const Top = recordPluginOf(
			"topped",
			class extends recordOf(
				blueprintOf((ctx) => ({ top: ctx.text })),
				{
					plugins: [Base],
				},
			) {},
		);
		const entries = formulaEntriesOf(
			formulaCatalogOf(
				formulaOf("based", { plugins: [Base] }),
				formulaOf("topped", { plugins: [Top] }),
			),
			{ export: "Tops" },
		);
		const topped = entries.find(
			({ name }) => name === "topped",
		) as FormulaCatalogEntry;
		const next = edited(topped, (entry) => {
			entry.requiredPlugins[0].fields.more = "text";
		});
		expect(linesOf(topped, next).join()).toContain("key more: a required key!");
	});

	test("tells what read the rows of earlier versions and no longer does (#689)", () => {
		const cases = [
			[
				(entry: FormulaCatalogEntry) =>
					edited(entry, (copy) => {
						copy.recordPlugins[0].fields.level = "integer";
					}),
				/^key level: has no fill now! ROWS /,
			],
			[
				(entry: FormulaCatalogEntry) =>
					edited(entry, (copy) => {
						copy.recordPlugins[0].fields.level.fill = 9;
						if (copy.recordPlugins[0].fields.level.with)
							copy.recordPlugins[0].fields.level.with.fill = 9;
					}),
				/^key level: is filled with 9, and was with 1!$/,
			],
			[
				(entry: FormulaCatalogEntry) =>
					edited(entry, (copy) => {
						const { scoredAt } = copy.recordPlugins[0].fields;
						delete scoredAt.renamedFrom;
						delete scoredAt.with?.renamedFrom;
					}),
				/^key scoredAt: is no longer read from "ratedAt"! ROWS /,
			],
		] as const;
		for (const [edit, line] of cases) {
			expect(linesOf(next, edit(next))[0]).toMatch(line);
		}
		expect(linesOf({ ...next, upgrade: true }, next)).toEqual([
			expect.stringMatching(/^other upgrade: is gone! ROWS /),
		]);
		// A key taken out leaves the names it had before too.
		const without = edited(next, (copy) => {
			delete copy.recordPlugins[0].fields.scoredAt;
			copy.drops.push("scoredAt");
		});
		expect(linesOf(next, without).join()).toContain(
			'ROWS a row that has "ratedAt" is refused',
		);
	});

	test("tells a sensitive key, the version of a plugin and where the code is from (#689)", () => {
		const one = (edit: Parameters<typeof edited>[1]) =>
			linesOf(old, edited(old, edit));
		expect(
			one((entry) => {
				entry.sensitive = { password: "Reads it." };
			}),
		).toEqual(["other sensitive.password: is used now!"]);
		expect(
			one((entry) => {
				entry.useCasePlugins[0].version = "3.0.0";
			}),
		).toEqual(["plugin rate: 1.0.0 -> 3.0.0"]);
		expect(
			one((entry) => {
				entry.module = "other-ratings";
			}),
		).toEqual(['other module: nothing -> "other-ratings"']);
	});

	test("what it does not know is a change, wherever it is (#689)", () => {
		for (const edit of [
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry,
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.gives,
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.gives.useCases.rate,
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.gives.indexes.byRating,
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.recordPlugins[0],
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.recordPlugins[0].fields.note,
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => entry.useCasePlugins[0],
			// biome-ignore lint/suspicious/noExplicitAny: it writes any data.
			(entry: any) => {
				entry.requires ??= {};
				return entry.requires;
			},
		]) {
			const to = edited(old, (entry) => {
				edit(entry).later = 1;
			});
			const changes = formulaChangesOf(old, to);
			expect(changes.map(({ breaking }) => breaking)).toEqual([true]);
			expect(changes[0]?.detail).toContain("1");
			// And in a version that has it already, when it goes.
			expect(formulaChangesOf(to, old)).toHaveLength(1);
		}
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
