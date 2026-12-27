import { expect, test } from "bun:test";
import { createIn } from "../src/step-kind";

test("a step creates in a repository only when create is its kind (#605)", () => {
	expect(createIn({ create: "counters", value: "$counter" })).toBe("counters");
	const add = { increment: "counters", id: "$input.id", by: { used: 1 } };
	expect(createIn(add)).toBeUndefined();
	expect(createIn({ ...add, create: "$counter" })).toBeUndefined();
	expect(createIn({ ...add, create: { metric: "a" } })).toBeUndefined();
});
