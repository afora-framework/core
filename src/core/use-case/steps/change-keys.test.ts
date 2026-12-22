import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
} from "../../../index";
import { problemOf } from "../../output/problem";
import { statusOf } from "../../output/status";
import { invalidStep, RUNNERS } from "./steps.fixtures";

const Missing = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Missing",
	message: "Missing.",
});

class Project extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string({ min: 1 }),
		tagline: ctx.optional.string,
		stars: ctx.optional.integer,
		secret: ctx.optional.string,
		pin: ctx.optional.string,
	})),
	{
		change: ["name", "tagline", "stars", "pin"],
		sensitive: ["secret", "pin"],
	},
) {}
const ProjectResponse = blueprintOf(() => ({ project: Project }));

const Form = blueprintOf((ctx) => ({
	name: ctx.optional.string,
	tagline: ctx.optional.json,
	stars: ctx.optional.integer,
}));

const build = {
	build: Project,
	values: { name: "One", tagline: "First", stars: 3, secret: "s" },
	as: "project",
};

describe.each(RUNNERS)(
	"change with clear, on %s",
	(_, { useCaseOf, stepsCase }) => {
		const changing = (step: object) => {
			const Case = stepsCase({
				blueprint: Form,
				response: ProjectResponse,
				steps: [
					build,
					{ change: "$project", ...step, as: "changed" },
					{ return: { project: "$changed" } },
				],
			});
			return async (input: object) =>
				((await new Case(input).execute()) as { project: Project }).project;
		};
		const several = changing({
			from: "$input",
			keys: ["name", "tagline"],
			clear: "empty",
			trim: true,
		});

		test("a key the input leaves out keeps its value (#357)", async () => {
			const project = await several({ name: " Two " });
			expect(project.name).toBe("Two");
			expect(project.tagline).toBe("First");
		});

		test("an empty or blank text clears an optional key, and a text sets it (#357)", async () => {
			for (const tagline of ["", "   ", null]) {
				const project = await several({ tagline });
				expect(project.tagline).toBeUndefined();
				expect(Object.hasOwn(project.toJSON(), "tagline")).toBe(false);
			}
			expect((await several({ tagline: " New " })).tagline).toBe("New");
		});

		test("a required key given an empty text is refused at that key (#357)", async () => {
			const error = await several({ name: " " }).catch((e) => e);
			expect(error.name).toBe("InvalidUseCaseInput");
			expect(statusOf(error)).toBe(400);
			expect(
				(problemOf(error, { status: 400 }) as { issues?: unknown }).issues,
			).toMatchObject([{ code: "required", path: ["name"] }]);
			// The path is the one of the input, not of the record.
			const renamed = changing({
				from: { tagline: "$input.name", name: "$input.tagline" },
				keys: ["tagline", "name"],
				clear: "empty",
			});
			const other = await renamed({ name: "x", tagline: "" }).catch((e) => e);
			expect(
				(problemOf(other, { status: 400 }) as { issues?: unknown }).issues,
			).toMatchObject([{ code: "required", path: ["tagline"] }]);
			// A value the input did not give is no error of the caller.
			const made = changing({
				from: { tagline: "a", name: "" },
				keys: ["tagline", "name"],
				clear: "empty",
			});
			expect((await made({}).catch((e) => e)).name).toBe("PropertyRequired");
		});

		test("a clear that reaches no optional key is refused as the step runs, when the record is known only then (#357)", async () => {
			const Projects = repositoryOf({
				entity: Project,
				provider: inMemoryProvider(),
				actions: ["create", "findById"],
			});
			const { id } = await Projects.create({ name: "One" });
			for (const step of [
				{ from: "$input", keys: ["name"] },
				{ key: "name", value: "$input.name" },
			]) {
				const Case = stepsCase({
					blueprint: blueprintOf((ctx) => ({
						id: ctx.id,
						name: ctx.optional.string,
					})),
					response: ProjectResponse,
					dependencies: { projects: Projects },
					steps: [
						{ find: "projects.findById", args: ["$input.id"], as: "project" },
						{ change: "$project", ...step, clear: "empty" },
						{ return: { project: "$project" } },
					],
				});
				const error = await new Case({ id, name: "Two" })
					.execute()
					.catch((e: unknown) => e);
				expect(error).toMatchObject({ name: "InvalidUseCaseStep" });
				expect(
					JSON.stringify((error as { details: unknown }).details),
				).toContain("change.clear needs an optional key");
			}
		});

		test('clear "null" clears on null only, for one key or several (#357)', async () => {
			for (const step of [
				{ key: "tagline", value: "$input.tagline", ifPresent: true },
				{ from: "$input", keys: ["tagline"] },
			]) {
				const change = changing({ ...step, clear: "null" });
				expect((await change({ tagline: null })).tagline).toBeUndefined();
				expect((await change({ tagline: "" })).tagline).toBe("");
				expect((await change({})).tagline).toBe("First");
			}
		});

		test("a sensitive change key is refused when the record is known only as the step runs (#357)", async () => {
			const Projects = repositoryOf({
				entity: Project,
				provider: inMemoryProvider(),
				actions: ["create", "findById"],
			});
			const { id } = await Projects.create({ name: "One" });
			const Case = stepsCase({
				blueprint: blueprintOf((ctx) => ({
					id: ctx.id,
					pin: ctx.optional.string,
				})),
				response: ProjectResponse,
				dependencies: { projects: Projects },
				steps: [
					{ find: "projects.findById", args: ["$input.id"], as: "project" },
					{ change: "$project", from: "$input", keys: ["pin"] },
					{ return: { project: "$project" } },
				],
			});
			const refused = await new Case({ id, pin: "1" }).execute().then(
				() => undefined,
				(error: { details?: unknown }) => error.details,
			);
			expect(refused).toMatchObject({ index: 1 });
			expect(JSON.stringify(refused)).toContain("sensitive");
		});

		test("without clear, null and an empty text are values as any other (#357)", async () => {
			const change = changing({ from: "$input", keys: ["tagline"] });
			expect((await change({ tagline: "" })).tagline).toBe("");
			const error = await change({ tagline: null }).catch((e) => e);
			expect(error.name).toBe("InvalidPropertyValue");
		});

		test("an absent from changes nothing, and one that is not an object is refused (#357)", async () => {
			const change = changing({ from: "$input.tagline", keys: ["tagline"] });
			const kept = await change({});
			expect(kept.tagline).toBe("First");
			expect(kept.updatedAt).toBeUndefined();
			const error = await change({ tagline: "text" }).catch((e) => e);
			expect(error.name).toBe("InvalidUseCaseStep");
		});

		const refused = (step: object) =>
			invalidStep(() =>
				stepsCase({
					blueprint: Form,
					steps: [build, { change: "$project", ...step }, { return: {} }],
				}),
			);

		test("a clear on a required key fails at declaration (#357)", () => {
			expect(
				refused({ key: "name", value: "$input.name", clear: "empty" }),
			).toMatchObject({ index: 1, code: "invalid_step" });
			expect(
				refused({ from: "$input", keys: ["name"], clear: "null" }).reason,
			).toContain("optional key");
		});

		test("the keys are change keys, named once, and a sensitive one is not among them (#357)", () => {
			const from = "$input";
			expect(refused({ from, keys: ["tagline", "secret"] })).toMatchObject({
				index: 1,
				code: "invalid_change_key",
			});
			expect(refused({ from, keys: ["tagline", "pin"] })).toMatchObject({
				index: 1,
				code: "invalid_change_key",
			});
			for (const keys of [[], ["name", "name"], "name", [1]]) {
				expect(refused({ from, keys }).code).toBe("invalid_step");
			}
			expect(refused({ from }).code).toBe("invalid_step");
			expect(refused({ from, keys: ["name"], key: "name" }).code).toBe(
				"invalid_step",
			);
			expect(refused({ from, keys: ["tagline"], clear: "blank" }).code).toBe(
				"invalid_step",
			);
			expect(refused({ from, keys: ["tagline"], trim: "yes" }).code).toBe(
				"invalid_step",
			);
		});

		test("strictSteps types the keys and the values of a change of several keys (#357)", async () => {
			const Projects = repositoryOf({
				entity: Project,
				provider: inMemoryProvider(),
				actions: ["create", "findById", "update"],
			});
			const settings = {
				name: "ChangeProject",
				blueprint: blueprintOf((ctx) => ({
					id: ctx.id,
					name: ctx.optional.string,
					tagline: ctx.optional.string,
				})),
				response: ProjectResponse,
				dependencies: { projects: Projects },
				errors: [Missing],
				strictSteps: true,
			} as const;
			const load = {
				find: "projects.findById",
				args: ["$input.id"],
				as: "project",
			} as const;
			const found = {
				ensure: "exists",
				value: "$project",
				error: Missing,
			} as const;
			class Change extends useCaseOf({
				...settings,
				steps: [
					load,
					found,
					{
						change: "$project",
						from: "$input",
						keys: ["name", "tagline"],
						clear: "empty",
						trim: true,
						as: "changed",
					},
					{ update: "projects", value: "$changed", as: "saved" },
					{ return: { project: "$saved" } },
				],
			}) {}
			const { id } = await Projects.create({ name: "One", tagline: "First" });
			const { project } = await new Change({ id, tagline: "" }).execute();
			expect(project.tagline).toBeUndefined();
			expect(project.name).toBe("One");

			const wrong = () => {
				useCaseOf({
					...settings,
					steps: [
						load,
						found,
						{
							change: "$project",
							from: "$input",
							// @ts-expect-error "secret" is not a change key
							keys: ["name", "secret"],
						},
						{ return: { project: "$project" } },
					],
				});
				useCaseOf({
					...settings,
					steps: [
						load,
						found,
						{
							change: "$project",
							// @ts-expect-error stars takes a number
							from: { stars: "$input.name" },
							keys: ["stars"],
						},
						{ return: { project: "$project" } },
					],
				});
			};
			expect(wrong).toBeFunction();
		});
	},
);
