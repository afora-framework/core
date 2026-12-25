import { expect, test } from "bun:test";
import { catalog, type Spec, validateSpec } from "@afora/codegen";
import { adaptCard } from "../src/adapt";
import { guaranteesOf } from "../src/guarantees";
import { keepsToCaller } from "../src/where-guarantees";

/** The notes of the caller, read by a `where` on the owner. */
const notesWhere = (where: unknown) => ({
	extended: {},
	spec: {
		version: 1,
		entities: { Note: { fields: { text: "text" }, plugins: ["ownable"] } },
		repositories: { Notes: { entity: "Note", actions: ["findMany"] } },
		useCases: {
			MyNotes: {
				input: { fields: {} },
				context: { fields: { userId: "id" } },
				response: { fields: { notes: { type: "Note", list: true } } },
				dependencies: { notes: "Notes" },
				implementation: {
					steps: [
						{
							find: "notes.findMany",
							args: [{ where }],
							as: "found",
						},
						{ return: { notes: "$found" } },
					],
				},
			},
		},
	} as unknown as Spec,
});

const notes = (ownerId: unknown) => notesWhere({ ownerId });

test("a range from the caller in place of equality is a guarantee lost (#659)", () => {
	const equal = notes("$context.userId");
	expect(validateSpec(equal.spec)).toEqual([]);
	const { lost, added } = guaranteesOf(
		equal,
		notes({ gte: "$context.userId" }),
	);
	expect(added).toEqual([]);
	expect(lost).toHaveLength(1);
	expect(lost[0]).toContain("owner: MyNotes");
});

test("the owner in a not, or in one branch of an or, is no guarantee of it (#661)", () => {
	const me = "$context.userId";
	const equal = notes(me);
	for (const where of [
		{ ownerId: { not: me } },
		{ or: [{ ownerId: me }, { text: "public" }] },
		{ or: [{ ownerId: me }, { ownerId: { not: me } }] },
		{ or: [{ ownerId: me }, { text: { not: { in: [] } } }] },
	]) {
		const other = notesWhere(where);
		expect(validateSpec(other.spec)).toEqual([]);
		const { lost, added } = guaranteesOf(equal, other);
		expect(lost).toHaveLength(1);
		expect(added).toEqual([]);
	}
	// Beside the condition on the owner, an or changes nothing.
	expect(
		guaranteesOf(
			equal,
			notesWhere({ ownerId: me, or: [{ text: "a" }, { text: "b" }] }),
		),
	).toEqual({ lost: [], added: [] });
	// Each branch keeps to the caller: one that does not is a loss.
	const mine = notesWhere({ or: [{ ownerId: me }, { text: me }] });
	const wide = notesWhere({ or: [{ ownerId: me }, { text: "public" }] });
	expect(guaranteesOf(mine, wide).lost).toHaveLength(2);
});

test("the probe and the guarantees tell what keeps a read to the caller (#661)", () => {
	const isCaller = (leaf: unknown) => leaf === "$context.userId";
	const me = { ownerId: "$context.userId" };
	for (const [where, keeps] of [
		[me, true],
		[{ or: [me, { text: "a" }] }, false],
		[{ or: [me, { ...me, text: "a" }] }, true],
		// A branch that is open and holds no value to read.
		[{ or: [me, { text: { not: { in: [] } } }] }, false],
		[{ or: [me, { text: [] }] }, false],
		[{ or: [me, {}] }, false],
		[{ ...me, or: [{ text: "a" }] }, true],
		[{ ownerId: { not: "$context.userId" } }, false],
		[{ ownerId: { gte: "$context.userId" } }, false],
		[{ ownerId: { in: ["$context.userId"] } }, true],
	] as const) {
		expect([where, keepsToCaller([{ where }], isCaller)]).toEqual([
			where,
			keeps,
		]);
	}
});

test("a card is as written when a branch of its or names a key the spec lacks (#661)", () => {
	const cardOf = (key: string) => {
		const { spec } = notesWhere({ or: [{ text: "a" }, { [key]: "b" }] });
		return {
			id: "either",
			names: { Note: "entity", Notes: "repository", MyNotes: "useCase" },
			fragment: { useCases: spec.useCases },
		} as unknown as Parameters<typeof adaptCard>[0];
	};
	const adapted = (key: string) =>
		adaptCard(cardOf(key), {
			spec: { ...notes("$context.userId").spec, useCases: {} },
			plugins: catalog().recordPlugins,
			validate: (spec) => validateSpec(spec as Spec),
		}).asWritten;
	expect(adapted("text")).toBeUndefined();
	expect(adapted("title")).toContain("title");
});

test("a search on the owner is no guarantee of it, and beside it changes nothing (#660)", () => {
	const me = "$context.userId";
	const equal = notes(me);
	for (const operator of ["startsWith", "contains"]) {
		const { lost, added } = guaranteesOf(
			equal,
			notesWhere({ ownerId: { [operator]: me, exact: true } }),
		);
		expect(lost).toHaveLength(1);
		expect(added).toEqual([]);
	}
	const beside = notesWhere({
		ownerId: me,
		text: { contains: "a", exact: true },
	});
	expect(validateSpec(beside.spec)).toEqual([]);
	expect(guaranteesOf(equal, beside)).toEqual({ lost: [], added: [] });
});
