import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { entityOf } from "../../std/entity";
import { recordOf } from "../../std/record";
import { InvalidEncryptedKey } from "../encryption/exceptions";
import { encryptionIn } from "./encrypted";
import { sequenceOf } from "./sequence-of";

const reasonOf = (declare: () => unknown): string => {
	try {
		declare();
	} catch (error) {
		if (error instanceof InvalidEncryptedKey) return error.message;
		throw error;
	}
	throw new Error("Expected the declaration to be refused");
};

const patient = blueprintOf((ctx) => ({
	name: ctx.string,
	document: ctx.string,
	born: ctx.optionalOf(ctx.dateTime),
}));

describe("the option encrypted of an entity", () => {
	test("an encrypted key is sensitive, at run time and in the types (#197)", () => {
		class Patient extends entityOf(patient, {
			name: "Patient",
			encrypted: ["document"],
		}) {}
		const one = new Patient({ name: "Ana", document: "123" });
		expect(one.document).toBe("123");
		const json = one.toJSON();
		expect(json.document).not.toBe("123");
		// @ts-expect-error a sensitive key is masked: its JSON is not its value
		const text: "123" = json.document;
		expect(text as string).not.toBe("123");
		expect(Patient.options.sensitive).toEqual(["document"]);
		expect([...(encryptionIn(Patient)?.keys ?? [])]).toEqual(["document"]);
	});

	test("the keys of a plugin can be encrypted, and an unknown key is refused (#197)", () => {
		class Factor extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Factor",
				plugins: (ctx) => [ctx.secondFactor],
				encrypted: ["secret", "pending"],
			},
		) {}
		expect(encryptionIn(Factor)?.keys.has("secret")).toBe(true);
		expect(() =>
			entityOf(patient, {
				name: "Patient",
				// @ts-expect-error not a key
				encrypted: ["documents"],
			}),
		).toThrow();
	});

	test("an entity without encrypted keys has no trace of the option (#197)", () => {
		class Patient extends entityOf(patient) {}
		expect(encryptionIn(Patient)).toBeUndefined();
	});

	test("what a store has to read is refused at declaration (#197)", () => {
		expect(
			reasonOf(() => entityOf(patient, { encrypted: ["document"] })),
		).toContain("needs its option name");
		expect(
			reasonOf(() =>
				entityOf(patient, {
					name: "Patient",
					unique: ["document"],
					encrypted: ["document"],
				}),
			),
		).toContain("is unique");
		expect(
			reasonOf(() =>
				entityOf(
					blueprintOf((ctx) => ({ document: ctx.slug })),
					{ name: "Patient", encrypted: ["document"] },
				),
			),
		).toContain("is unique");
		expect(
			reasonOf(() =>
				entityOf(patient, {
					name: "Patient",
					expires: { at: "born" },
					encrypted: ["born"],
				}),
			),
		).toContain("expires");
		expect(
			reasonOf(() =>
				entityOf(
					blueprintOf((ctx) => ({
						clinic: ctx.string,
						number: sequenceOf({ per: "clinic" }),
					})),
					{ name: "Patient", encrypted: ["number"] },
				),
			),
		).toContain("assigned by afora");
		class Clinic extends entityOf(patient, { name: "Clinic" }) {}
		expect(
			reasonOf(() =>
				entityOf(
					blueprintOf(() => ({ clinic: Clinic })),
					{ name: "Patient", encrypted: ["clinic"] },
				),
			),
		).toContain("holds an entity");
		expect(
			reasonOf(() =>
				entityOf(
					blueprintOf((ctx) => ({ document: ctx.string, copy: ctx.string })),
					{
						name: "Patient",
						derive: { copy: "document" },
						sensitive: ["copy"],
						encrypted: ["document"],
					},
				),
			),
		).toContain('"copy" is derived from "document"');
	});

	test("acceptPlain names only encrypted keys (#197)", () => {
		expect(
			reasonOf(() =>
				entityOf(patient, {
					name: "Patient",
					encrypted: ["document"],
					// @ts-expect-error not an encrypted key
					acceptPlain: ["name"],
				}),
			),
		).toContain("acceptPlain");
		expect(
			reasonOf(() =>
				entityOf(patient, {
					name: "Patient",
					encrypted: ["document", "document"],
				}),
			),
		).toContain("twice");
	});

	test("two keys cannot take the value of one previous key (#197)", () => {
		const two = (encrypted: string[]) => () =>
			entityOf(
				blueprintOf((ctx) => ({
					open: ctx.string.with({ renamedFrom: "doc" }),
					document: ctx.string.with({ renamedFrom: "doc" }),
					other: ctx.string,
				})),
				{ name: "Patient", encrypted } as never,
			);
		for (const key of ["open", "document"]) {
			expect(two([key])).toThrow(
				'"open" and "document" both have renamedFrom "doc"',
			);
		}
		// As before, where neither is encrypted.
		expect(two(["other"])).not.toThrow();
	});

	test("a copy of a key of an entity it holds has to be encrypted too (#197)", () => {
		class Patient extends entityOf(
			blueprintOf((ctx) => ({ document: ctx.string, city: ctx.string })),
			{ name: "Patient", encrypted: ["document"] },
		) {}
		const visit = (options: object) => () =>
			entityOf(
				blueprintOf((ctx) => ({ patient: Patient, copy: ctx.string })),
				{ name: "Visit", ...options } as never,
			);
		const document = { derive: { copy: "patient.document" } };
		expect(visit({ ...document, sensitive: ["copy"] })).toThrow(
			'"copy" is derived from "patient.document", which is encrypted',
		);
		expect(visit({ ...document, encrypted: ["copy"] })).not.toThrow();
		expect(visit({ derive: { copy: "patient.city" } })).not.toThrow();

		// A record is stored with the entity that holds it.
		class Summary extends recordOf(
			blueprintOf((ctx) => ({ patient: Patient, copy: ctx.string })),
			{ ...document, sensitive: ["copy"] } as never,
		) {}
		const chart = (options: object) => () =>
			entityOf(
				blueprintOf((ctx) => ({ all: ctx.listOf(Summary) })),
				{ name: "Chart", ...options } as never,
			);
		expect(chart({})).toThrow('list "all" in encrypted too');
	});
});
