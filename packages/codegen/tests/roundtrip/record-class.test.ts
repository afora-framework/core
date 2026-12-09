import { afterAll, describe, expect, test } from "bun:test";
import { extractSpec, type Spec, validateSpec } from "../../src";
import {
	type Any,
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./harness";

afterAll(cleanProjects);

const IMPORTS = { "records.Address": "../handlers/address#Address" };

const ADDRESS_CLASS = `import { AddressBase } from "../places/address.record";

export class Address extends AddressBase {
	format(): string {
		return \`\${this.street}, \${this.zip}\`;
	}
}
`;

const spec: Spec = {
	version: 1,
	name: "places",
	output: { dir: "src/places" },
	records: {
		Address: {
			fields: { street: "text", zip: "text" },
			implementation: { import: "../handlers/address#Address" },
		},
	},
	entities: { Hotel: { fields: { name: "text", address: "Address" } } },
	repositories: {
		Hotels: { entity: "Hotel", actions: ["create", "findById"] },
	},
};

describe("JSON -> app -> JSON: a record with a class written by hand", () => {
	test("generates clean code, behaves and extracts to the same spec (#200)", async () => {
		expect(validateSpec(spec)).toEqual([]);
		const project = await buildProject(
			[{ root: ".", spec }],
			{},
			{ "src/handlers/address.ts": ADDRESS_CLASS },
		);
		await lintAndTypecheck(project);
		const { App } = project.domains["."] as Any;
		const hotel = await App.repositories.Hotels.create({
			name: "Sea View",
			address: { street: "Main 1", zip: "100" },
		});
		const found = await App.repositories.Hotels.findById(hotel.id);
		expect(found.address.format()).toBe("Main 1, 100");
		expect(App.describe().records.Address.implementation).toBe("class");

		const extracted = extractSpec(App, {
			outputDir: "src/places",
			imports: IMPORTS,
		});
		expect(validateSpec(extracted)).toEqual([]);
		expect(canonical(extracted)).toEqual(canonical(spec));
	}, 180_000);
});
