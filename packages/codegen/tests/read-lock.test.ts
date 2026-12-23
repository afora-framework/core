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
	specWarnings,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

/** Spaces of an owner, at most 3. */
const spaces = (
	find: object = {},
	commands: unknown = {
		Adding: { transaction: true, useCases: { add: "AddSpace" } },
	},
) =>
	({
		version: 1,
		name: "spaces",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Owner: { fields: { name: "text" } },
			Space: { fields: { ownerId: "string" } },
		},
		repositories: {
			Owners: { entity: "Owner", actions: ["findById", "findMany", "create"] },
			Spaces: { entity: "Space", actions: ["count", "create"] },
		},
		exceptions: {
			LimitReached: { layer: "use-case", message: "The limit was reached." },
		},
		useCases: {
			AddSpace: {
				input: { fields: { id: "string" } },
				response: { fields: { space: "Space" } },
				dependencies: { owners: "Owners", spaces: "Spaces" },
				errors: ["LimitReached"],
				implementation: {
					steps: [
						{
							find: "owners.findById",
							args: ["$input.id"],
							lock: true,
							as: "owner",
							...find,
						},
						{ ensure: "exists", value: "$owner", error: "LimitReached" },
						{
							find: "spaces.count",
							args: [{ where: { ownerId: "$owner.id" } }],
							as: "used",
						},
						{
							ensure: "lessThan",
							value: "$used",
							other: 3,
							error: "LimitReached",
						},
						{
							build: "Space",
							values: { ownerId: "$owner.id" },
							as: "space",
						},
						{ create: "spaces", value: "$space" },
						{ return: { space: "$space" } },
					],
				},
			},
		},
		...(commands === undefined ? {} : { commands }),
	}) as unknown as Spec;

const issues = (spec: Spec) =>
	validateSpec(spec).map(({ code, path }) => `${code}@${path.join(".")}`);

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

describe("lock in afora.json", () => {
	test("is generated, type-checked, run and extracted back (#606)", async () => {
		const spec = spaces();
		expect(issues(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(specWarnings(spec)).toEqual([]);
		const dir = await makeProject(generate(spec), {});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App, Owner } = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
		expect(
			App.describe().useCases.AddSpace.implementation.steps[0],
		).toMatchObject({
			find: "owners.findById",
			lock: true,
		});
		const { id } = await App.repositories.Owners.create(
			new Owner({ name: "Ana" }),
		);
		const calls = await Promise.allSettled(
			Array.from({ length: 6 }, () => App.commands.Adding.run("add", { id })),
		);
		expect(calls.filter(({ status }) => status === "fulfilled")).toHaveLength(
			3,
		);
	}, 30_000);

	test("only true, and only on findBy<Key> (#606)", () => {
		const at = "@useCases.AddSpace.implementation.steps.0.lock";
		expect(issues(spaces({ lock: false }))).toEqual([`invalid_lock${at}`]);
		expect(issues(spaces({ find: "owners.findMany", args: [] }))).toContain(
			`invalid_lock${at}`,
		);
		expect(Value.Check(specSchema, spaces({ lock: false }))).toBe(false);
		for (const args of [undefined, [], "$input", ["$input.id", {}]]) {
			expect(issues(spaces({ args }))).toEqual([`invalid_lock${at}`]);
		}
		for (const options of [{ lock: true }, { literal: { lock: true } }]) {
			expect(
				issues(spaces({ lock: undefined, args: ["$input.id", options] })),
			).toContain("invalid_lock@useCases.AddSpace.implementation.steps.0.args");
		}
	});

	test("an option other than lock of a find by a key is refused, as when it runs", () => {
		const at = "@useCases.AddSpace.implementation.steps.0.args.1";
		const given = (option: unknown) =>
			issues(spaces({ args: ["$input.id", option], lock: undefined }));
		for (const option of [
			{ withDeleted: true },
			{ literal: { withDeleted: true } },
			"text",
		]) {
			expect(given(option)).toEqual([`invalid_args${at}`]);
		}
		expect(given({})).toEqual([]);
		expect(given("$input.id")).toEqual([]);
	});

	test("a command without a transaction is reported, also through a use case it calls (#606)", () => {
		const without = { Adding: { useCases: { add: "AddSpace" } } };
		expect(issues(spaces({}, without))).toEqual([
			"lock_without_transaction@commands.Adding.useCases.add",
		]);
		const spec = spaces({}, { Adding: { useCases: { add: "Outer" } } });
		const outer = {
			...spec,
			useCases: {
				...spec.useCases,
				Outer: {
					input: { fields: { id: "string" } },
					response: { fields: { space: "Space" } },
					dependencies: { addSpace: "AddSpace" },
					implementation: {
						steps: [
							{ call: "addSpace", input: { id: "$input.id" }, as: "made" },
							{ return: { space: "$made.space" } },
						],
					},
				},
			},
		} as unknown as Spec;
		expect(issues(outer)).toEqual([
			"lock_without_transaction@commands.Adding.useCases.add",
		]);
	});

	test("a job that runs the use case itself is reported (#606)", () => {
		const jobs = (run: string) =>
			({ ...spaces(), delivery: {}, jobs: { add: { run } } }) as Spec;
		expect(issues(jobs("AddSpace"))).toEqual([
			"lock_without_transaction@jobs.add.run",
		]);
		expect(issues(jobs("Adding.add"))).toEqual([]);
	});

	test("a derived command gets the transaction, whatever the provider (#606)", () => {
		const { commands: _commands, ...rest } = spaces() as Spec & {
			commands: unknown;
		};
		const spec = {
			...rest,
			provider: { import: "./provider.ts#provider" },
			outputs: { Api: { pipe: [{ sink: "openapi" }] } },
		} as unknown as Spec;
		const { commands } = deriveSpec(spec).spec as Spec;
		expect(Object.values(commands ?? {})).toEqual([
			expect.objectContaining({ transaction: true }),
		]);
	});

	test("the warning of a check with no transaction names lock (#606)", () => {
		const [warning] = specWarnings(
			spaces(
				{ lock: undefined },
				{ Adding: { useCases: { add: "AddSpace" } } },
			),
		);
		expect(warning?.code).toBe("read_then_write_without_transaction");
		expect(warning?.message).toContain('"lock": true');
	});
});
