import { expect, test } from "bun:test";
import { Meta } from "typebox/schema";
import { JSON_SCHEMA_2020_12 } from "./meta-schema";

test("the meta-schema held by afora is TypeBox's draft 2020-12 (#235)", () => {
	const typebox: unknown = Meta["https://json-schema.org/draft/2020-12/schema"];
	expect(JSON_SCHEMA_2020_12 as unknown).toEqual(typebox);
	expect(JSON.stringify(JSON_SCHEMA_2020_12)).toBe(JSON.stringify(typebox));
});
