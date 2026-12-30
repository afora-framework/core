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
import { makeProject, removeProject, run } from "./project";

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

/** `spec`, where the versions of the project are aggregated and answered through a view of a blueprint. */
function tallied(
	versions: unknown = {
		give: { literal: "count", last: { max: "number" } },
	},
): Spec {
	const base = spec({
		include: { versions },
	}) as unknown as {
		repositories: { Versions: { actions: string[] } };
		blueprints: unknown;
		views: unknown;
		useCases: { ShowProject: Record<string, unknown> };
	};
	base.repositories.Versions.actions = ["create", "aggregate"];
	base.blueprints = {
		Tally: { fields: { literal: "integer", last: "integer?" } },
	};
	base.views = {
		TallyView: {
			of: "Tally",
			fields: { total: "$.literal", last: "$.last" },
		},
	};
	Object.assign(base.useCases.ShowProject, {
		response: { fields: { name: "string", versions: "TallyView" } },
		implementation: {
			steps: [
				{
					find: "projects.findById",
					args: ["$input.id"],
					include: { versions },
					as: "project",
				},
				{ ensure: "exists", value: "$project", error: "ProjectNotFound" },
				{
					return: {
						name: "$project.entity.name",
						versions: { view: "TallyView", of: "$project.versions" },
					},
				},
			],
		},
	});
	return base as unknown as Spec;
}

test("a step include with give type-checks and round-trips (#663)", async () => {
	const input = tallied();
	expect(validateSpec(input)).toEqual([]);
	expect(Value.Check(specSchema, input)).toBe(true);
	const files = generate(input);
	const dir = await makeProject(files);
	projects.push(dir);
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
	const { App } = await import(join(dir, "src/domain/index.ts"));
	const { Projects, Versions } = App.repositories;
	const { id: projectId } = await Projects.create({ name: "site" });
	for (const number of [1, 3]) await Versions.create({ projectId, number });
	const shown = await App.commands.Catalog.run("show", {
		id: projectId,
		most: 0,
	});
	expect(JSON.parse(JSON.stringify(shown))).toEqual({
		name: "site",
		versions: { total: 2, last: 3 },
	});
	expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(input));
	expect(generate(extractSpec(App))).toEqual(files);
}, 60_000);

test("what an include gives is checked as an aggregate (#663)", () => {
	const at = "useCases.ShowProject.implementation.steps.0.include.versions";
	const told = (versions: unknown) =>
		validateSpec(tallied(versions))
			.map(({ path, message }) => `${path.join(".")}: ${message}`)
			.join("\n");
	expect(told({ give: { literal: { sum: "nope" } } })).toContain(
		`${at}.give.literal.sum: "nope" is not a key`,
	);
	expect(told({ give: {} })).toContain('"give" is an object of 1 to 32');
	expect(told({ give: { literal: { sum: "$input.id" } } })).toContain(
		"written out",
	);
	for (const other of [{ count: true }, { limit: 1 }, { orderBy: [] }]) {
		expect(told({ give: { literal: "count" }, ...other })).toContain(
			'"give" takes neither "count", "orderBy" nor "limit".',
		);
	}
});

test("an include gives nothing of a sensitive key (#663)", () => {
	const input = tallied() as unknown as {
		entities: { Version: { sensitive?: string[] } };
	};
	input.entities.Version.sensitive = ["number"];
	expect(
		validateSpec(input as unknown as Spec)
			.map(({ message }) => message)
			.join("\n"),
	).toContain('"number" is sensitive');
});

test("a count with more than a count type-checks with bun check (#663)", async () => {
	const input = spec({
		include: {
			languages: { orderBy: [{ key: "code" }] },
			versions: { count: true, where: { number: 1 } },
		},
	});
	expect(validateSpec(input)).toEqual([]);
	const dir = await makeProject(generate(input));
	projects.push(dir);
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
}, 60_000);
