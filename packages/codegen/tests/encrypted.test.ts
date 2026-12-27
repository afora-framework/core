import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	compactSpec,
	environmentVariablesOf,
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { diffApi } from "../src/diff";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const clinic = {
	version: 1,
	name: "clinic",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Patient: {
			fields: {
				name: "text",
				document: "text",
				weight: "number",
				visits: "integer",
				phone: "string?",
			},
			change: ["name", "document", "weight", "visits"],
			sensitive: ["phone"],
			encrypted: ["weight", "document"],
			acceptPlain: ["weight"],
		},
		Factor: {
			fields: {},
			versioned: true,
			plugins: ["secondFactor"],
			encrypted: ["secret", "pending"],
		},
	},
	repositories: {
		Patients: {
			entity: "Patient",
			actions: [
				"create",
				"findById",
				"findMany",
				"increment",
				"patch",
				"findPage",
			],
		},
		Factors: {
			entity: "Factor",
			actions: ["create", "findBySubject", "update"],
		},
	},
	useCases: {
		Read: {
			input: { fields: { id: "string" } },
			response: { fields: { name: "text" } },
			dependencies: { patients: "Patients" },
			errors: ["RepositoryEntityNotFound"],
			implementation: {
				steps: [
					{ find: "patients.findById", args: ["$input.id"], as: "patient" },
					{
						ensure: "exists",
						value: "$patient",
						error: "RepositoryEntityNotFound",
					},
					{ return: { name: "$patient.name" } },
				],
			},
		},
	},
} as unknown as Spec;

const edit = (change: (copy: Any) => void): Spec => {
	const copy = structuredClone(clinic) as Any;
	delete copy.useCases;
	change(copy);
	return copy;
};
const codes = (spec: Spec) =>
	validateSpec(spec).map(({ code, path }) => `${code}@${path.join(".")}`);
const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));

describe("encrypted in a spec", () => {
	test("is valid, and in the JSON Schema (#197)", () => {
		expect(validateSpec(edit(() => {}))).toEqual([]);
		expect(Value.Check(specSchema, clinic)).toBe(true);
	});

	test.each<[string, (copy: Any) => void, string]>([
		[
			"a key it does not have",
			(c) => c.entities.Patient.encrypted.push("documento"),
			"unknown_field@entities.Patient.encrypted.2",
		],
		[
			"something that is not a list of keys, each once",
			(c) => c.entities.Patient.encrypted.push("weight"),
			"invalid_option@entities.Patient.encrypted",
		],
		[
			"a unique key",
			(c) => {
				c.entities.Patient.unique = ["document"];
			},
			"invalid_encrypted@entities.Patient.encrypted.1",
		],
		[
			"a unique key of a plugin",
			(c) => c.entities.Factor.encrypted.push("subject"),
			"invalid_encrypted@entities.Factor.encrypted.2",
		],
		[
			"an identity key",
			(c) => c.entities.Patient.encrypted.push("createdAt"),
			"invalid_encrypted@entities.Patient.encrypted.2",
		],
		[
			"a sequence",
			(c) => {
				c.entities.Patient.fields.number = { sequence: {} };
				c.entities.Patient.encrypted.push("number");
			},
			"invalid_encrypted@entities.Patient.encrypted.2",
		],
		[
			"the date it expires at",
			(c) => {
				c.entities.Patient.fields.until = "dateTime?";
				c.entities.Patient.expires = { at: "until" };
				c.entities.Patient.encrypted.push("until");
			},
			"invalid_encrypted@entities.Patient.encrypted.2",
		],
		[
			"an entity",
			(c) => {
				c.entities.Patient.fields.factor = "Factor";
				c.entities.Patient.encrypted.push("factor");
			},
			"invalid_encrypted@entities.Patient.encrypted.2",
		],
		[
			"a source of a key in clear",
			(c) => {
				c.entities.Patient.fields.copy = "text";
				c.entities.Patient.derive = { copy: "document" };
				c.entities.Patient.sensitive.push("copy");
			},
			"invalid_encrypted@entities.Patient.derive.copy",
		],
		[
			"an acceptPlain that is not encrypted",
			(c) => {
				c.entities.Patient.acceptPlain = ["name"];
			},
			"invalid_encrypted@entities.Patient.acceptPlain.0",
		],
		[
			"encrypted in a record",
			(c) => {
				c.records = { Note: { fields: { body: "text" }, encrypted: ["body"] } };
			},
			"unknown_key@records.Note.encrypted",
		],
		[
			"an index",
			(c) => {
				c.repositories.Patients.indexes = { by: { where: ["document"] } };
			},
			"invalid_encrypted@repositories.Patients.indexes.by.where.0",
		],
		[
			"an index in order",
			(c) => {
				c.repositories.Patients.indexes = {
					by: { where: ["name"], orderBy: "document" },
				};
			},
			"invalid_index@repositories.Patients.indexes.by.orderBy",
		],
		[
			"findManyBy",
			(c) => c.repositories.Patients.actions.push("findManyByDocument"),
			"invalid_encrypted@repositories.Patients.actions.6",
		],
		[
			"a scope",
			(c) => {
				c.repositories.Patients.scope = {
					key: "document",
					context: "document",
				};
			},
			"invalid_encrypted@repositories.Patients.scope.key",
		],
		[
			"increment with no other number",
			(c) => {
				c.entities.Patient.change = ["weight"];
			},
			"increment_needs_number@repositories.Patients.actions.3",
		],
	])("refuses %s (#197)", (_name, change, code) => {
		expect(codes(edit(change))).toContain(code);
	});

	const step = (steps: unknown[]) =>
		codes(
			edit((c) => {
				c.useCases = {
					Read: {
						input: { fields: { document: "text", id: "string" } },
						response: { fields: { ok: "boolean" } },
						dependencies: { patients: "Patients" },
						implementation: { steps: [...steps, { return: { ok: true } }] },
					},
				};
			}),
		);
	const at = "useCases.Read.implementation.steps.0";

	test("refuses a step that matches, orders by or increments one (#197)", () => {
		const document = "$input.document";
		const find = (query: unknown) => [
			{ find: "patients.findMany", args: [query], as: "found" },
		];
		expect(step(find({ where: { document } }))).toContain(
			`invalid_encrypted@${at}.args.0.where.document`,
		);
		expect(
			step(find({ where: { or: [{ name: "x" }, { document }] } })),
		).toContain(`invalid_encrypted@${at}.args.0.where.or.1.document`);
		expect(
			step(find({ orderBy: [{ key: "document", direction: "asc" }] })),
		).toContain(`invalid_encrypted@${at}.args.0.orderBy.0.key`);
		expect(
			step([
				{
					patch: "patients",
					id: "$input.id",
					set: { name: "x" },
					where: { document },
				},
			]),
		).toContain(`invalid_encrypted@${at}.where.document`);
		expect(
			step([
				{ increment: "patients", id: "$input.id", by: { weight: 1 } },
			]).some((code) => code.includes(`${at}.by`)),
		).toBe(true);
		expect(
			step([{ increment: "patients", id: "$input.id", by: { visits: 1 } }]),
		).toEqual([]);
	});

	test("refuses a standard use case that matches or orders by one (#197)", () => {
		const generic = (name: string, options: object) =>
			codes(
				edit((copy) => {
					copy.entities.Patient.fields.ownerId = "id";
					copy.entities.Patient.encrypted.push("ownerId");
					copy.repositories.Patients.actions.push(
						"exists",
						"restore",
						"delete",
					);
					copy.repositories.Patients.deletion = "soft";
					copy.useCases = {
						Use: { generic: name, repository: "Patients", options },
					};
				}),
			);
		const owner = { context: "userId" };
		expect(generic("list", { owner })).toEqual([
			"invalid_generic_option@useCases.Use.options.owner",
		]);
		expect(generic("restore", { owner })).toEqual([
			"invalid_generic_option@useCases.Use.options.owner",
		]);
		expect(
			generic("list", { orderBy: [{ key: "document", direction: "asc" }] }),
		).toEqual(["invalid_generic_option@useCases.Use.options.orderBy"]);
		expect(generic("get", { owner })).toEqual([]);
	});

	test("refuses an index that searches one (#197)", () => {
		expect(
			codes(
				edit((copy) => {
					copy.repositories.Patients.indexes = {
						words: { where: [], search: ["document"] },
					};
				}),
			),
		).not.toEqual([]);
	});

	test("refuses two keys that take the value of one previous key (#197)", () => {
		const two = (encrypted: string[]) =>
			codes(
				edit((copy) => {
					copy.entities.Visit = {
						fields: {
							open: { type: "text", renamedFrom: "doc" },
							document: { type: "text", renamedFrom: "doc" },
							other: "text",
						},
						encrypted,
					};
				}),
			);
		for (const key of ["open", "document"]) {
			expect(two([key])).toEqual([
				"invalid_encrypted@entities.Visit.fields.document.renamedFrom",
			]);
		}
		expect(two(["other"])).toEqual([]);
	});

	test("refuses a copy of a key of an entity it holds (#197)", () => {
		const visit = (options: object) =>
			codes(
				edit((copy) => {
					copy.entities.Visit = {
						fields: { patient: "Patient", copy: "text" },
						derive: { copy: "patient.document" },
						...options,
					};
				}),
			);
		expect(visit({ sensitive: ["copy"] })).toEqual([
			"invalid_encrypted@entities.Visit.derive.copy",
		]);
		expect(visit({ encrypted: ["copy"] })).toEqual([]);
		expect(
			codes(
				edit((copy) => {
					copy.records = {
						Summary: {
							fields: { patient: "Patient", copy: "text" },
							sensitive: ["copy"],
							derive: { copy: "patient.document" },
						},
					};
					copy.entities.Visit = { fields: { all: "Summary[]" } };
				}),
			),
		).toEqual(["invalid_encrypted@entities.Visit.fields.all"]);
	});

	test("is masked wherever a sensitive key is (#197)", () => {
		const list = (options: object) =>
			codes(
				edit((c) => {
					c.useCases = {
						List: { generic: "list", repository: "Patients", options },
					};
				}),
			);
		expect(list({ filter: ["name"] })).toEqual([]);
		expect(list({ filter: ["document"] })).not.toEqual([]);
		expect(list({ where: ["document"] })).not.toEqual([]);
		const contracts = generateClient(clinic)
			.files.map(({ contents }) => contents)
			.join("\n");
		expect(contracts).not.toContain("document");
	});

	test("names the variable the keys come from in the environment (#197)", () => {
		expect(environmentVariablesOf(clinic)).toEqual([
			{
				name: "AFORA_ENCRYPTION_KEYS",
				required: true,
				from: ["entities.Factor", "entities.Patient"],
			},
		]);
	});

	test("one that stops being encrypted is weaker (#197)", () => {
		const plain = edit((c) => {
			c.entities.Patient.encrypted = ["weight"];
			c.entities.Patient.sensitive = ["phone", "document"];
		});
		const { changes } = diffApi(
			{ value: clinic as Any },
			{ value: plain as Any },
		);
		expect(changes).toContainEqual(
			expect.objectContaining({
				effect: "weaker",
				name: "entities.Patient.document",
				detail: "is no longer encrypted in the store",
			}),
		);
	});
});

describe("round trip", () => {
	test("JSON -> generate -> type-check -> run -> extract is equal (#197)", async () => {
		const files = generate(clinic);
		const entities = files.find(({ path }) => path.endsWith("entities.ts"));
		expect(entities?.contents).toContain('encrypted: ["document", "weight"]');
		expect(entities?.contents).toContain('acceptPlain: ["weight"]');
		const dir = await makeProject(files);
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const { Patient, Factor } = App.describe().entities;
		expect(Patient.encrypted).toEqual(["document", "weight"]);
		expect(Patient.acceptPlain).toEqual(["weight"]);
		expect(Patient.options.sensitive.toSorted()).toEqual([
			"document",
			"phone",
			"weight",
		]);
		expect(Factor.encrypted).toEqual(["pending", "secret"]);
		expect(canonical(extractSpec(App))).toEqual(canonical(clinic));
	}, 120_000);

	test("a sensitive key that is encrypted too is written once (#197)", () => {
		const twice = edit((c) => c.entities.Patient.sensitive.push("document"));
		expect(canonical(twice)).toEqual(canonical(edit(() => {})));
	});
});
