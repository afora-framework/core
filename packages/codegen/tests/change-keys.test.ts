import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	blueprintOf,
	commandOf,
	entityOf,
	enumOf,
	inMemoryProvider,
	optionalOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { compileRoutes } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	generateClient,
	generateValidators,
	normalizeSpec,
	type Spec,
	type StepSpec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const several = {
	change: "$found",
	from: "$input",
	keys: ["name", "tagline"],
	clear: "empty",
	trim: true,
	as: "changed",
};

const projectsOf = (
	change: object,
	input: object = {
		id: "string",
		name: "string?",
		tagline: "string?",
		goal: { type: "text", clearable: true },
	},
): Spec =>
	({
		version: 1,
		name: "projects",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Project: {
				fields: {
					name: "text",
					tagline: "text?",
					goal: "text?",
					pin: "string?",
				},
				change: ["name", "tagline", "goal", "pin"],
				sensitive: ["pin"],
			},
		},
		repositories: {
			Projects: {
				entity: "Project",
				actions: ["findById", "create", "update"],
			},
		},
		exceptions: { NoProject: { layer: "use-case", message: "No project." } },
		useCases: {
			ChangeProject: {
				input: { fields: input },
				response: { fields: { project: "Project" } },
				dependencies: { projects: "Projects" },
				errors: ["NoProject"],
				route: { method: "patch", path: "/projects/{id}" },
				implementation: {
					steps: [
						{ find: "projects.findById", args: ["$input.id"], as: "found" },
						{ ensure: "exists", value: "$found", error: "NoProject" },
						change,
						{
							change: "$found",
							key: "goal",
							value: "$input.goal",
							ifPresent: true,
							clear: "null",
						},
						{ update: "projects", value: "$found", as: "saved" },
						{ return: { project: "$saved" } },
					] as StepSpec[],
				},
			},
		},
		commands: { Work: { useCases: { change: "ChangeProject" } } },
	}) as Spec;

/** A use case that builds a project and then runs `change`, whose keys are then known. */
const building = (change: object): Spec => {
	const spec = projectsOf(several) as unknown as {
		useCases: Record<string, { implementation: { steps: unknown[] } }>;
	};
	(
		spec.useCases.ChangeProject as never as { implementation: object }
	).implementation = {
		steps: [
			{ build: "Project", values: { name: "One" }, as: "found" },
			change,
			{ create: "projects", value: "$found", as: "saved" },
			{ return: { project: "$saved" } },
		],
	};
	return spec as unknown as Spec;
};
const found = (spec: Spec) =>
	validateSpec(spec).map(
		({ code, path }) => `${code}@${path.slice(2).join("/")}`,
	);

describe("a change of several keys in afora.json", () => {
	test("validates, generates, clears and round-trips with a clearable input (#357, #418)", async () => {
		const spec = projectsOf(several);
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		const dir = await makeProject(generate(spec), {});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const domain = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(spec));
		const { id } = await domain.App.repositories.Projects.create({
			name: "One",
			tagline: "First",
			goal: "Ship",
		});
		const change = async (input: object) =>
			(await domain.App.useCases.ChangeProject.run({ id, ...input })).project;
		const cleared = await change({ tagline: " ", goal: null });
		expect(cleared.tagline).toBeUndefined();
		expect(cleared.goal).toBeUndefined();
		expect(cleared.name).toBe("One");
		expect((await change({ name: " Two " })).name).toBe("Two");
	}, 60_000);

	test("check reports a wrong key, list, clear or trim, and a clear on a required key (#357)", () => {
		const at = "implementation/steps/1";
		const { keys: _keys, ...withoutKeys } = several;
		expect(found(building(several))).toEqual([]);
		for (const [change, issue] of [
			[{ ...several, keys: ["name", "nme"] }, `invalid_change_key@${at}/keys`],
			[{ ...several, keys: ["name", "pin"] }, `invalid_change_key@${at}/keys`],
			[{ ...several, keys: [] }, `invalid_step@${at}/keys`],
			[{ ...several, keys: ["name", "name"] }, `invalid_step@${at}/keys`],
			[{ ...several, clear: "blank" }, `invalid_step@${at}/clear`],
			[{ ...several, trim: "yes" }, `invalid_step@${at}/trim`],
			[{ ...several, keys: ["name"] }, `invalid_step@${at}/clear`],
			[
				{ change: "$found", key: "name", value: "x", clear: "null" },
				`invalid_step@${at}/clear`,
			],
		] as const) {
			expect(found(building(change))).toContain(issue);
		}
		expect(found(building(withoutKeys))).toContain(`invalid_step@${at}`);
	});

	test("a clearable key is refused in an entity, itself or through a blueprint, and is always optional (#418)", () => {
		const spec = projectsOf(several) as unknown as {
			entities: { Project: { fields: Record<string, unknown> } };
			blueprints?: object;
		};
		spec.blueprints = {
			Card: { fields: { text: { type: "text", clearable: true } } },
		};
		expect(validateSpec(spec as never)).toEqual([]);
		spec.entities.Project.fields.goal = { type: "text", clearable: true };
		expect(found(spec as never)).toContain("invalid_field@fields/goal");
		spec.entities.Project.fields.goal = "text?";
		spec.entities.Project.fields.card = "Card?";
		expect(found(spec as never)).toContain("invalid_field@fields/card");
		expect(
			found(
				projectsOf(several, {
					id: "string",
					name: "text?",
					tagline: "text?",
					goal: { type: "text", optional: false, clearable: true },
				}),
			),
		).toContain("invalid_field@input/fields/goal/clearable");
	});

	test("the generated client and the validators type and take null for a clearable key only (#418)", async () => {
		const spec = projectsOf(several);
		const client = Object.values(generateClient(spec as never))
			.map((file) => (typeof file === "string" ? file : JSON.stringify(file)))
			.join("\n");
		expect(client).toContain("goal: clearableOf(ctx.text)");
		const { files, issues } = generateValidators(spec);
		expect(issues.filter(({ path }) => path[2] === "input")).toEqual([]);
		const dir = await makeProject(files as never, {});
		projects.push(dir);
		const { ChangeProjectInput } = await import(
			join(dir, "src/domain/validators/index.ts")
		);
		expect(ChangeProjectInput.safeParse({ id: "a", goal: null })).toEqual({
			value: { id: "a", goal: null },
		});
		expect(
			ChangeProjectInput.safeParse({ id: "a", tagline: null }).issues,
		).toMatchObject([{ path: ["tagline"] }]);
	}, 60_000);

	test("the contracts of a standard update say what null clears, and give a client that sends it (#418)", async () => {
		class Page extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				bio: ctx.optional.text,
				tags: ctx.list.optional.string,
				mood: optionalOf(enumOf(["calm", "busy"])),
			})),
			{ name: "Page", change: ["title", "bio", "tags", "mood"] },
		) {}
		const Pages = repositoryOf({
			entity: Page,
			actions: ["findById", "update", "create"],
			provider: inMemoryProvider(),
		});
		class UpdatePage extends StdUseCases.context.update(Pages, {
			name: "UpdatePage",
			route: { method: "patch", path: "/pages/{id}" },
		}) {}
		const table = compileRoutes(
			outputOf({
				name: "Api",
				commands: [
					commandOf({ name: "Pages", useCases: { update: UpdatePage } }),
				],
			}).operations,
			{ contracts: {} },
			{ output: { name: "Api", statuses: {} } },
			{ source: "test" },
		);
		const document = JSON.parse(
			table.contracts?.handle().body ?? "null",
		) as Spec;
		expect(validateSpec(document)).toEqual([]);
		const input = document.useCases?.UpdatePage?.input;
		const { fields } = input as { fields: Record<string, unknown> };
		expect(fields.title).toBe("text?");
		expect(fields.bio).toEqual({
			type: "text",
			optional: true,
			clearable: true,
		});
		expect(fields.tags).toEqual({
			type: "string",
			list: true,
			optional: true,
			clearable: true,
		});
		expect(JSON.stringify(document.entities ?? document.records)).not.toContain(
			"clearable",
		);
	});
});
