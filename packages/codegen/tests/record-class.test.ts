import { describe, expect, test } from "bun:test";
import { generate, type Spec, validateSpec } from "../src";

const codes = (spec: unknown) =>
	validateSpec(spec).map((i) => `${i.code}@${i.path.join(".")}`);

type Draft = {
	version: number;
	records: Record<string, Record<string, unknown>>;
	entities: Record<string, Record<string, unknown>>;
	repositories: Record<string, Record<string, unknown>>;
	blueprints?: Record<string, Record<string, unknown>>;
};

/** A record with a class written by hand, held by an entity as a field and as a list. */
const base = (): Draft => ({
	version: 1,
	records: {
		Address: {
			fields: { street: "text", zip: "text" },
			implementation: { import: "../domain-code/address#Address" },
		},
	},
	entities: {
		Hotel: { fields: { name: "text", main: "Address", others: "Address[]" } },
	},
	repositories: { Hotels: { entity: "Hotel", actions: ["create"] } },
});

const recordIn = (spec: Draft, name: string) =>
	spec.records[name] as Record<string, unknown>;

const filesOf = (spec: unknown) =>
	Object.fromEntries(
		generate(spec as Spec).map((file) => [
			file.path.slice("src/domain/".length),
			file.contents,
		]),
	);

describe("a record with a class written by hand: validation", () => {
	test("is valid with an import (#200)", () => {
		expect(codes(base())).toEqual([]);
	});

	test("an implementation is an import (#200)", () => {
		const spec = base();
		recordIn(spec, "Address").implementation = { steps: [] };
		expect(codes(spec)).toEqual([
			"invalid_implementation@records.Address.implementation",
		]);
		recordIn(spec, "Address").implementation = { import: "no-export" };
		expect(codes(spec)).toEqual([
			"invalid_import@records.Address.implementation",
		]);
	});

	test("the name of the generated base is free (#200)", () => {
		const spec = base();
		spec.blueprints = { AddressBase: { fields: { x: "text" } } };
		expect(codes(spec)).toEqual([
			"name_collision@records.Address.implementation",
		]);
	});

	test("the class cannot live in a file the generator writes (#200)", () => {
		const spec = base();
		recordIn(spec, "Address").implementation = {
			import: "./address.record#Address",
		};
		expect(codes(spec)).toContain(
			"generated_file@records.Address.implementation",
		);
	});

	test("two records whose files have one name are a file_collision (#200)", () => {
		const spec = {
			version: 1,
			records: {
				HTTPServer: {
					fields: { name: "text" },
					implementation: { import: "../a#A" },
				},
				HttpServer: {
					fields: { name: "text" },
					implementation: { import: "../b#B" },
				},
			},
		};
		expect(codes(spec)).toEqual(["file_collision@records.HttpServer"]);
	});

	test("a module holding two record classes that name each other is an import_cycle (#200)", () => {
		const spec = base();
		spec.records = {
			Address: {
				fields: { street: "text", geo: "Geo" },
				implementation: { import: "../domain-code/all#Address" },
			},
			Geo: {
				fields: { lat: "number" },
				implementation: { import: "../domain-code/all#Geo" },
			},
		};
		expect(codes(spec)).toEqual([
			"import_cycle@records.Address.implementation",
		]);
	});
});

describe("a record with a class written by hand: generation", () => {
	test("the base has a file of its own, and the class is used wherever the record is (#200)", () => {
		const files = filesOf(base());
		expect(files["address.record.ts"]).toContain(
			"export class AddressBase extends recordOf(",
		);
		expect(files["address.record.ts"]).toContain('{ name: "Address" },');
		expect(files["entities.ts"]).toContain(
			'import { Address } from "../domain-code/address";',
		);
		expect(files["entities.ts"]).toContain("main: Address,");
		expect(files["entities.ts"]).toContain("others: listOf(Address),");
		expect(files["application.ts"]).toContain(
			'import { Address } from "../domain-code/address";',
		);
		expect(files["application.ts"]).toContain("records: { Address }");
		expect(files["index.ts"]).toContain(
			'export { Address } from "../domain-code/address";',
		);
		expect(files["index.ts"]).toContain('export * from "./address.record";');
		expect(files["records.ts"] ?? "").not.toContain("class Address ");
	});

	test("an export of another name is aliased (#200)", () => {
		const spec = base();
		recordIn(spec, "Address").implementation = {
			import: "../domain-code/address#AddressRecord",
		};
		const files = filesOf(spec);
		expect(files["entities.ts"]).toContain("main: AddressRecord,");
		expect(files["application.ts"]).toContain("Address: AddressRecord");
		expect(files["index.ts"]).toContain(
			'export { AddressRecord as Address } from "../domain-code/address";',
		);
	});

	test("a spec without implementation generates what it did (#200)", () => {
		const spec = base();
		delete recordIn(spec, "Address").implementation;
		const files = filesOf(spec);
		expect(files["records.ts"]).toContain("export class Address extends");
		expect(files["address.record.ts"]).toBeUndefined();
	});
});
