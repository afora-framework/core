import { describe, expect, test } from "bun:test";
import { applicationOf, blueprintOf, recordOf } from "@afora/core";
import { extractSpec, generate, validateSpec } from "../src";

/** A record whose class carries a method written by hand. */
class Address extends recordOf(
	blueprintOf((ctx) => ({ street: ctx.text, zip: ctx.text })),
	{ name: "Address" },
) {
	format() {
		return `${this.street}, ${this.zip}`;
	}
}

const App = applicationOf({ name: "places", records: { Address } });

describe("extract: a record with a class written by hand", () => {
	test("writes the implementation when imports maps the record (#200)", () => {
		const spec = extractSpec(App, {
			imports: { "records.Address": "../domain-code/address#Address" },
		});
		expect(spec.records?.Address).toEqual({
			fields: { street: "text", zip: "text" },
			implementation: { import: "../domain-code/address#Address" },
		});
		expect(validateSpec(spec)).toEqual([]);
		const files = generate(spec).map((file) => file.path);
		expect(files).toContain("src/domain/address.record.ts");
	});

	test("without a mapping the extraction keeps working, without the implementation (#200)", () => {
		const spec = extractSpec(App);
		expect(spec.records?.Address).toEqual({
			fields: { street: "text", zip: "text" },
		});
		expect(validateSpec(spec)).toEqual([]);
	});

	test("an empty subclass or a plain record needs no mapping and gets no implementation (#200)", () => {
		class Plain extends recordOf(
			blueprintOf((ctx) => ({ street: ctx.text })),
			{ name: "Plain" },
		) {}
		const spec = extractSpec(
			applicationOf({ name: "places", records: { Plain } }),
			{ imports: { "records.Plain": "../domain-code/plain#Plain" } },
		);
		expect(spec.records?.Plain).not.toHaveProperty("implementation");
	});
});
