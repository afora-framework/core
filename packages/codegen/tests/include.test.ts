import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	deriveSpec,
	extractSpec,
	generate,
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

const parents = {
	projectId: { repository: "Projects", onDelete: "cascade" },
};

/** Projects with languages and versions, and one use case whose first step is `find`. */
function spec(find: Record<string, unknown> = {}): Spec {
	return {
		version: 1,
		name: "catalog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Project: { fields: { name: "string" } },
			Language: { fields: { projectId: "string", code: "string" } },
			Version: { fields: { projectId: "string", number: "integer" } },
			Link: { fields: { fromId: "string", toId: "string" } },
		},
		repositories: {
			Projects: {
				entity: "Project",
				actions: ["create", "findById", "count"],
			},
			Languages: {
				entity: "Language",
				actions: ["create", "findMany"],
				parents,
			},
			Versions: { entity: "Version", actions: ["create", "count"], parents },
			Links: {
				entity: "Link",
				actions: ["create"],
				parents: { fromId: parents.projectId, toId: parents.projectId },
			},
		},
		exceptions: { ProjectNotFound: { layer: "use-case", status: 404 } },
		useCases: {
			ShowProject: {
				errors: ["ProjectNotFound"],
				input: { fields: { id: "string", most: "integer" } },
				response: {
					fields: {
						name: "string",
						languages: { type: "Language", list: true },
						versions: "integer",
					},
				},
				dependencies: {
					projects: "Projects",
					languages: "Languages",
					versions: "Versions",
					links: "Links",
				},
				implementation: {
					steps: [
						{
							find: "projects.findById",
							args: ["$input.id"],
							include: {
								languages: { orderBy: [{ key: "code" }], limit: "$input.most" },
								versions: { count: true },
							},
							as: "project",
							...find,
						},
						{
							ensure: "exists",
							value: "$project",
							error: "ProjectNotFound",
						},
						{
							return: {
								name: "$project.entity.name",
								languages: "$project.languages",
								versions: "$project.versions",
							},
						},
					],
				},
			},
		},
		commands: { Catalog: { useCases: { show: "ShowProject" } } },
	} as unknown as Spec;
}

describe("include in a find step", () => {
	test("validates, generates, runs and round trips (#355)", async () => {
		const input = spec();
		expect(validateSpec(input)).toEqual([]);
		expect(Value.Check(specSchema, input)).toBe(true);
		const dir = await makeProject(generate(input));
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Projects, Languages, Versions } = App.repositories;
		const { id: projectId } = await Projects.create({ name: "site" });
		for (const code of ["pt", "en", "fr"]) {
			await Languages.create({ projectId, code });
		}
		await Versions.create({ projectId, number: 1 });
		const shown = await App.commands.Catalog.run("show", {
			id: projectId,
			most: 2,
		});
		expect(JSON.parse(JSON.stringify(shown))).toMatchObject({
			name: "site",
			languages: [{ code: "en" }, { code: "fr" }],
			versions: 1,
		});
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(input));
		expect(generate(extractSpec(App))).toEqual(generate(input));
	});

	test("the actions of the children are derived from it (#355)", () => {
		const input = spec() as unknown as {
			repositories: Record<string, { actions?: string[] }>;
			useCases: { ShowProject: { dependencies: Record<string, string> } };
		};
		for (const name of ["Languages", "Versions"]) {
			delete input.repositories[name]?.actions;
		}
		const { spec: derived } = deriveSpec(input as unknown as Spec);
		const { repositories } = derived as unknown as typeof input;
		expect(repositories.Languages?.actions).toEqual(["findMany"]);
		expect(repositories.Versions?.actions).toEqual(["count"]);
		expect(validateSpec(input as unknown as Spec)).toEqual([]);
	});

	test("says what is wrong and where (#355)", () => {
		const at = ["useCases", "ShowProject", "implementation", "steps", 0];
		const issuesOf = (include: unknown, find = {}) =>
			validateSpec(spec({ include, ...find })).map(({ code, path }) => ({
				code,
				at: path.slice(at.length).join("."),
			}));
		const wrong: [unknown, string, string][] = [
			[{}, "invalid_include", "include"],
			[{ entity: {} }, "invalid_include", "include.entity"],
			[{ language: {} }, "unknown_dependency", "include.language"],
			[{ projects: {} }, "invalid_include", "include.projects"],
			[{ links: {} }, "invalid_include", "include.links"],
			[{ links: { by: "id" } }, "invalid_include", "include.links.by"],
			[{ languages: 1 }, "invalid_include", "include.languages"],
			[
				{ languages: { offset: 1 } },
				"invalid_include",
				"include.languages.offset",
			],
			[
				{ languages: { limit: -1 } },
				"invalid_include",
				"include.languages.limit",
			],
			[
				{ versions: { count: true, limit: 1 } },
				"invalid_include",
				"include.versions",
			],
			[
				{ languages: { where: { cod: "x" } } },
				"unknown_key",
				"include.languages.where.cod",
			],
			[
				{ languages: { where: { projectId: "x" } } },
				"invalid_include",
				"include.languages.where.projectId",
			],
			[
				{ languages: { orderBy: [{ key: "cod" }] } },
				"unknown_key",
				"include.languages.orderBy.0.key",
			],
			[
				{ languages: { limit: "$nope" } },
				"unbound_reference",
				"include.languages.limit",
			],
		];
		for (const [include, code, where] of wrong) {
			expect(issuesOf(include)).toEqual([{ code, at: where }]);
		}
		expect(
			issuesOf({
				languages: {},
				versions: { count: true },
				links: { by: "toId" },
			}),
		).toEqual([]);
		expect(
			issuesOf({ languages: {} }, { find: "projects.count", args: [] }),
		).toEqual([{ code: "invalid_include", at: "include" }]);
	});
});
