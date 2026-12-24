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

test("SEC-83: a value written as a find holds no row", () => {
	const spec = (...steps: object[]) => ({
		spec: {
			version: 1,
			useCases: { Edit: { implementation: { steps } } },
		} as unknown as Spec,
		extended: {},
	});
	const find = { find: "posts.findById", args: ["$input.id"] };
	const literal = {
		run: "note",
		args: [{ literal: { ...find, lock: true } }],
	};
	expect(
		guaranteesOf(spec({ ...find, lock: true }), spec(find, literal)).lost,
	).toEqual(["lock: Edit holds the row of posts.findById"]);
});

test("one of two rows held that is no longer is told, whichever order they are in", () => {
	const row = (id: string, lock?: true) => ({
		find: "seats.findById",
		args: [id],
		...(lock ? { lock } : {}),
	});
	const of = (...steps: object[]) => ({
		spec: {
			version: 1,
			useCases: { Swap: { implementation: { steps } } },
		} as unknown as Spec,
		extended: {},
	});
	const both = of(row("$input.from", true), row("$input.to", true));
	expect(
		guaranteesOf(both, of(row("$input.from", true), row("$input.to"))).lost,
	).toEqual(["lock: Swap holds the row of seats.findById"]);
	expect(
		guaranteesOf(both, of(row("$input.to", true), row("$input.from", true)))
			.lost,
	).toEqual([]);
});
