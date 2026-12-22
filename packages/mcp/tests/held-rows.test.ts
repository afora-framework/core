import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import { guaranteesOf } from "../src/guarantees";

/** A use case that holds a row inside a list of steps, or only reads it. */
const checked = (lock?: true) => ({
	spec: {
		version: 1,
		useCases: {
			AddSpace: {
				implementation: {
					steps: [
						{
							cases: "$input.id",
							present: [{ find: "owners.findById", args: ["$input.id"], lock }],
							absent: [],
						},
						{ return: {} },
					],
				},
			},
		},
	} as unknown as Spec,
	extended: {},
});

test("a lock a change removes is a guarantee lost (#606)", () => {
	const line = "lock: AddSpace holds the row of owners.findById";
	expect(guaranteesOf(checked(true), checked()).lost).toEqual([line]);
	expect(guaranteesOf(checked(), checked(true))).toEqual({
		lost: [],
		added: [line],
	});
});
