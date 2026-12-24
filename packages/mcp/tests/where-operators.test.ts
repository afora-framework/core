import { expect, test } from "bun:test";
import { type Spec, validateSpec } from "@afora/codegen";
import { guaranteesOf } from "../src/guarantees";

/** The notes of the caller, read by a `where` on the owner. */
const notes = (ownerId: unknown) => ({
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
							args: [{ where: { ownerId } }],
							as: "found",
						},
						{ return: { notes: "$found" } },
					],
				},
			},
		},
	} as unknown as Spec,
});

test("a range from the caller in place of equality is a guarantee lost (#659)", () => {
	const equal = notes("$context.userId");
	expect(validateSpec(equal.spec)).toEqual([]);
	const { lost } = guaranteesOf(equal, notes({ gte: "$context.userId" }));
	expect(lost).toHaveLength(1);
	expect(lost[0]).toContain("owner: MyNotes");
});
