import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	Integer,
	StringProperty,
} from "@afora/core";
import { extractSpec, type Spec, validateSpec } from "../src";

describe("the with of chained refinements, extracted", () => {
	test("leaves out an inherited default the new options reject (#381)", () => {
		const Values = blueprintOf(() => ({
			raised: Integer.with({ default: 5 }).with({ min: 10 }),
			kept: Integer.with({ default: 15 }).with({ min: 10 }),
			explicit: Integer.with({ default: 5 }).with({ min: 10, default: 12 }),
			lowered: Integer.with({ default: 50 }).with({ max: 10 }),
			cut: StringProperty.with({ default: "abcdef" }).with({ max: 3 }),
		}));
		const spec = extractSpec(
			applicationOf({ name: "values", blueprints: { Values } }),
		) as Spec;
		expect(validateSpec(spec)).toEqual([]);
		expect(spec.blueprints?.Values).toMatchObject({
			fields: {
				raised: { type: "integer", with: { min: 10 } },
				kept: { with: { default: 15, min: 10 } },
				explicit: { with: { default: 12, min: 10 } },
				// Without it the demo value would be 0, not the closest to 50.
				lowered: { with: { default: 10, max: 10 } },
				cut: { with: { default: "abc", max: 3 } },
			},
		});
		const fields = spec.blueprints?.Values as unknown as {
			readonly fields: { readonly raised: { readonly with: object } };
		};
		expect(fields.fields.raised.with).not.toHaveProperty("default");
	});
});
