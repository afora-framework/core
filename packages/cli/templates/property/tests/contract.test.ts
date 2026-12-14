import { describe, expect, it } from "bun:test";
import { blueprintBuilderOf, Std } from "@afora/core";
import { propertyContract } from "@afora/core/testing";
import { AforaTemplate, aforaTemplatePlugin } from "../src/index.js";

// The contract of a property: what it accepts, what it rejects, what it
// stores, and that it parses the same through every door.
propertyContract({ describe, it, expect }, AforaTemplate, {
	valid: ["ABC-1234", " xyz-0001 "],
	invalid: [undefined, "ABC-12", 42],
	stored: [[" xyz-0001 ", "XYZ-0001"]],
});

describe("aforaTemplatePlugin", () => {
	it("adds the property to the ctx of a builder", () => {
		const blueprintOf = blueprintBuilderOf(Std, aforaTemplatePlugin);
		const Item = blueprintOf((ctx) => ({ code: ctx.aforaTemplate }));
		const parsed = Item.safeParse({ code: " abc-1234 " });
		expect(parsed.issues).toBeUndefined();
		expect(parsed.issues ? undefined : parsed.value).toEqual({
			code: "ABC-1234",
		});
	});
});
