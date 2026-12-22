import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { blueprintOf, entityOf, listOf, sequenceOf } from "@afora/core";
import { Value } from "typebox/value";
import {
	catalog,
	compactSpec,
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const deploys = {
	version: 1,
	name: "deploys",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Project: { fields: { name: "text" } },
		Deploy: {
			fields: {
				projectId: "string",
				number: { sequence: { per: "projectId" } },
				position: { sequence: {} },
				note: "text?",
			},
			change: ["note"],
		},
		Version: {
			fields: { project: "Project", number: { sequence: { per: "project" } } },
		},
	},
	repositories: {
		Projects: { entity: "Project", actions: ["create", "findById"] },
		Deploys: {
			entity: "Deploy",
			actions: ["create", "findById", "findPage", "update"],
		},
		Versions: {
			entity: "Version",
			actions: ["create"],
			relations: ["Projects"],
		},
	},
	useCases: {
		CreateDeploy: { generic: "create", repository: "Deploys" },
		UpdateDeploy: { generic: "update", repository: "Deploys" },
	},
	commands: {
		Deploying: {
			useCases: { create: "CreateDeploy", update: "UpdateDeploy" },
		},
	},
} as unknown as Spec;

/** The spec with `edit` applied, and its issues as `code path`. */
function issuesOf(edit: (spec: Any) => void): string[] {
	const spec = structuredClone(deploys) as Any;
	edit(spec);
	return validateSpec(spec).map(
		(issue) => `${issue.code} ${issue.path.join("/")}`,
	);
}

describe("sequence in afora.json", () => {
	test("is a valid field of an entity, in the JSON Schema too (#353)", () => {
		expect(validateSpec(deploys)).toEqual([]);
		expect(Value.Check(specSchema, deploys)).toBe(true);
		const wrong = structuredClone(deploys) as Any;
		wrong.entities.Deploy.fields.number.sequence.by = "x";
		expect(Value.Check(specSchema, wrong)).toBe(false);
		expect(
			catalog().factories.find(({ name }) => name === "sequence")?.spec,
		).toContain('"sequence"');
	});

	test("generates ctx.sequence, and comes back unchanged (#353)", async () => {
		const files = generate(deploys);
		const entities = files.find(({ path }) => path.endsWith("entities.ts"));
		expect(entities?.contents).toContain(
			'number: ctx.sequence({ per: "projectId" }),',
		);
		expect(entities?.contents).toContain("position: ctx.sequence(),");
		const dir = await makeProject(files);
		projects.push(dir);
		const { App }: Any = await import(join(dir, "src/domain/index.ts"));
		const extracted = extractSpec(App, { outputDir: "src/domain" });
		expect(normalizeSpec(extracted)).toEqual(normalizeSpec(deploys));
		expect(generate(extracted)).toEqual(files);
		const { Deploying } = App.commands;
		const { item } = await Deploying.run("create", { projectId: "a" });
		expect([item.number, item.position]).toEqual([1, 1]);
		expect((compactSpec(deploys) as Any).entities.Deploy.fields.number).toEqual(
			{ sequence: { per: "projectId" } },
		);
	});

	test("the client reads the number of a response (#353)", () => {
		const spec = structuredClone(deploys) as Any;
		spec.useCases.GetDeploy = {
			input: { fields: { id: "id" } },
			response: { fields: { item: "Deploy" } },
			dependencies: { deploys: "Deploys" },
			route: { method: "get", path: "/deploys/{id}" },
			implementation: { import: "./get-deploy.ts#GetDeploy" },
		};
		const { files } = generateClient(spec);
		expect(files.map(({ contents }) => contents).join("\n")).toContain(
			"number: ctx.optional.integer",
		);
	});

	test("an invalid sequence is an issue where it is declared (#353)", () => {
		const at = "invalid_sequence entities/Deploy";
		const fields = (value: unknown) => (spec: Any) => {
			spec.entities.Deploy.fields.number = value;
		};
		expect(issuesOf(fields({ sequence: { per: "nope" } }))).toEqual([
			`${at}/fields/number/sequence/per`,
		]);
		expect(issuesOf(fields({ sequence: { per: "id" } }))).toEqual([
			`${at}/fields/number/sequence/per`,
		]);
		expect(issuesOf(fields({ sequence: { per: "note" } }))).toEqual([
			`${at}/fields/number/sequence/per`,
		]);
		expect(issuesOf(fields({ sequence: { per: "position" } }))).toEqual([
			`${at}/fields/number/sequence/per`,
		]);
		expect(issuesOf(fields({ sequence: { by: "x" } }))).toContain(
			`${at}/fields/number/sequence`,
		);
		expect(issuesOf(fields({ sequence: true }))).toContain(
			`${at}/fields/number/sequence`,
		);
		expect(issuesOf(fields({ sequence: {}, optional: true }))).toContain(
			"unknown_key entities/Deploy/fields/number/optional",
		);
		expect(
			issuesOf((spec) => spec.entities.Deploy.change.push("number")),
		).toContain(`${at}/change/1`);
		expect(
			issuesOf((spec) => spec.entities.Deploy.change.push("projectId")),
		).toEqual([`${at}/fields/number/sequence/per`]);
		expect(
			issuesOf((spec) => {
				spec.entities.Deploy.sensitive = ["projectId"];
			}),
		).toEqual([`${at}/fields/number/sequence/per`]);
	});

	test("only an entity has one, as a key of its own (#353)", () => {
		expect(
			issuesOf((spec) => {
				spec.blueprints = { Slot: { fields: { n: { sequence: {} } } } };
			}),
		).toEqual(["invalid_sequence blueprints/Slot/fields/n"]);
		expect(
			issuesOf((spec) => {
				spec.records = { Slot: { fields: { n: { sequence: {} } } } };
			}),
		).toEqual(["invalid_sequence records/Slot/fields/n"]);
		expect(
			issuesOf((spec) => {
				spec.entities.Deploy.fields.in = {
					fields: { n: { sequence: {} } },
				};
			}),
		).toEqual(["invalid_sequence entities/Deploy/fields/in/fields/n"]);
	});

	test("a number counted per a key is unique only in the tenant (#353)", () => {
		const unique = (spec: Any) => {
			spec.entities.Deploy.unique = ["number"];
			spec.useCases = {};
			spec.commands = {};
		};
		expect(issuesOf(unique)).toEqual([
			"invalid_sequence entities/Deploy/unique/0",
		]);
		expect(
			issuesOf((spec) => {
				unique(spec);
				spec.repositories.Deploys.scope = {
					key: "projectId",
					context: "projectId",
				};
			}),
		).toEqual([]);
	});

	test("two repositories that would count apart are an issue (#353)", () => {
		const second = (
			per: string | undefined,
			scopes: readonly (string | undefined)[],
			edit: (spec: Any) => void = () => {},
		) =>
			issuesOf((spec) => {
				spec.entities.Deploy.fields = {
					projectId: "string",
					teamId: "string",
					number: { sequence: per === undefined ? {} : { per } },
				};
				spec.entities.Deploy.change = [];
				spec.useCases = {};
				spec.commands = {};
				spec.repositories.More = { entity: "Deploy", actions: ["create"] };
				for (const [index, key] of scopes.entries()) {
					if (key === undefined) continue;
					spec.repositories[index === 0 ? "Deploys" : "More"].scope = {
						key,
						context: key,
					};
				}
				edit(spec);
			}).filter((found) => found.startsWith("invalid_sequence"));
		const refused = ["invalid_sequence repositories/More"];
		expect(second(undefined, ["projectId", undefined])).toEqual(refused);
		expect(second(undefined, [undefined, "projectId"])).toEqual(refused);
		expect(second("teamId", ["projectId", undefined])).toEqual(refused);
		expect(second(undefined, ["projectId", "teamId"])).toEqual(refused);
		expect(
			second(undefined, ["projectId", undefined], (spec) => {
				delete spec.repositories.More.actions;
			}),
		).toEqual(refused);
		expect(second("projectId", ["projectId", undefined])).toEqual([]);
		expect(second(undefined, ["projectId", "projectId"])).toEqual([]);
		expect(
			second(undefined, ["projectId", undefined], (spec) => {
				spec.repositories.More.actions = ["findMany"];
			}),
		).toEqual([]);
		expect(
			second(undefined, ["projectId", undefined], (spec) => {
				spec.providers = { other: "inMemory" };
				spec.repositories.More.provider = "other";
			}),
		).toEqual([]);
	});

	test("repositories of extended specs are counted with the others (#353)", () => {
		const at = (spec: Any, extended: Any) =>
			validateSpec(spec, extended).map(
				({ code, path }) => `${code} ${path.join("/")}`,
			);
		const entities = {
			Invoice: {
				fields: { tenantId: "string", number: { sequence: {} } },
			},
		};
		const scoped = {
			entity: "Invoice",
			actions: ["create"],
			scope: { key: "tenantId", context: "tenantId" },
		};
		const base = {
			spec: { version: 1, name: "base", entities, repositories: {} },
		} as Any;
		const withRepository = (name: string, repositories: Any) =>
			({
				spec: { version: 1, name, extends: ["base"], repositories },
				extends: { base },
			}) as Any;
		const one = withRepository("one", { Scoped: scoped });
		const plain = { entity: "Invoice", actions: ["create"] };
		expect(
			at(
				{
					version: 1,
					name: "app",
					extends: ["one"],
					repositories: { All: plain },
				},
				{ one },
			),
		).toEqual(["invalid_sequence repositories/All"]);
		expect(
			at(
				{ version: 1, name: "app", extends: ["one", "two"] },
				{ one, two: withRepository("two", { All: plain }) },
			),
		).toEqual(["invalid_sequence extends/1"]);
	});

	test("no option of a standard use case gives the number (#353)", () => {
		expect(
			issuesOf((spec) => {
				spec.useCases.CreateDeploy.options = { values: { number: 3 } };
			}),
		).toEqual(["invalid_generic_option useCases/CreateDeploy/options/values"]);
	});

	test("a provider that makes tables gets the one of the counters (#353)", () => {
		const spec = structuredClone(deploys) as Any;
		spec.provider = {
			use: "drizzle",
			options: { db: { import: "./db.ts#db" } },
		};
		const providers = [
			{
				name: "drizzle",
				module: "@afora/drizzle",
				export: "drizzleProvider",
				tables: {
					export: "drizzleTableOf",
					dialect: "postgres",
					sequences: "drizzleSequencesTable",
				},
			},
		];
		const schemaOf = (given: Any) =>
			generate(given, {}, { providers }).find(({ path }) =>
				path.endsWith("schema.ts"),
			)?.contents;
		expect(schemaOf(spec)).toContain(
			'export const aforaSequencesTable = drizzleSequencesTable("postgres");',
		);
		expect(schemaOf(spec)).toContain("afora_sequences: aforaSequencesTable");
		delete spec.entities.Deploy.fields.number;
		delete spec.entities.Deploy.fields.position;
		delete spec.entities.Version.fields.number;
		expect(schemaOf(spec)).not.toContain("equences");
	});

	test("the core refuses what the spec refuses (#353)", () => {
		expect(() =>
			entityOf(blueprintOf(() => ({ n: listOf(sequenceOf()) }))),
		).toThrow();
	});
});
