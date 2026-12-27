import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	checkSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	type StepSpec,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

/* The steps `patchMany`, `incrementMany` and `deleteMany` in afora.json (#664). */

const patch = {
	patchMany: "tasks",
	where: { listId: "$input.listId", status: { not: "done" } },
	set: { status: "done", note: null },
	limit: 100,
	as: "written",
};
const erase = {
	deleteMany: "tasks",
	where: { listId: "$input.listId" },
	limit: 100,
	as: "written",
};
const answer = [{ return: { count: "$written.count" } }];

const tasks = (
	steps: readonly unknown[],
	more: {
		readonly entity?: object;
		readonly repository?: object;
		readonly spec?: object;
	} = {},
): Spec => ({
	version: 1,
	name: "tasks",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Task: {
			fields: {
				listId: "string",
				code: "string",
				status: { enum: ["open", "done"] },
				note: "text?",
				tries: "integer?",
			},
			unique: ["code"],
			change: ["status", "note", "tries", "code"],
			versioned: true,
			...more.entity,
		},
	},
	repositories: { Tasks: { entity: "Task", ...more.repository } },
	exceptions: { TooMany: { layer: "use-case", message: "Too many." } },
	useCases: {
		Work: {
			input: { fields: { listId: "string?", given: "json?" } },
			response: { fields: { count: "integer" } },
			dependencies: { tasks: "Tasks" },
			errors: ["TooMany"],
			implementation: { steps: steps as StepSpec[] },
		},
	},
	commands: { TaskCommand: { useCases: { work: "Work" } } },
	...more.spec,
});
const issues = (
	step: object,
	more?: Parameters<typeof tasks>[1],
): readonly string[] =>
	validateSpec(tasks([step, ...answer], more)).map(
		({ code, path }) => `${code}@${path.join("/")}`,
	);
const at = (path: string) => `useCases/Work/implementation/steps/0/${path}`;

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

describe("writes over many rows in afora.json", () => {
	test("they are generated, type-checked, run and extracted back, their actions derived (#664)", async () => {
		const steps = [
			{ ...patch, catch: { RepositoryLimitExceeded: "TooMany" }, limit: 2 },
			{
				incrementMany: "tasks",
				where: { or: [{ listId: "$input.listId" }, { tries: { gt: 5 } }] },
				by: { tries: 1 },
				limit: 50,
			},
			{ ...erase, where: { tries: { gte: 7 } }, as: "erased" },
			...answer,
		];
		const spec = tasks(steps);
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(
			normalizeSpec(spec).repositories?.Tasks?.actions?.toSorted(),
		).toEqual(["deleteMany", "incrementMany", "patchMany"]);
		const whole = tasks(steps, {
			repository: {
				actions: [
					"create",
					"findMany",
					"patchMany",
					"incrementMany",
					"deleteMany",
				],
			},
		});
		const dir = await makeProject(generate(whole), {});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(whole));
		const make = (listId: string, code: string, tries?: number) =>
			App.repositories.Tasks.create({ listId, code, status: "open", tries });
		await make("a", "1");
		await make("a", "2", 3);
		await make("b", "3", 6);
		for (const code of ["4", "5", "6"]) await make("c", code);
		expect(await App.useCases.Work.run({ listId: "a" })).toMatchObject({
			count: 2,
		});
		const stored = async () =>
			(await App.repositories.Tasks.findMany())
				.map(
					(task: { code: string; status: string; tries?: number }) =>
						`${task.code} ${task.status} ${task.tries}`,
				)
				.toSorted();
		const after = [
			"1 done 1",
			"2 done 4",
			"4 open undefined",
			"5 open undefined",
			"6 open undefined",
		];
		expect(await stored()).toEqual(after);
		const past = await App.useCases.Work.run({ listId: "c" }).catch(
			(error: Error) => error.name,
		);
		expect(past).toBe("TooMany");
		expect(await stored()).toEqual(after);
	}, 120_000);

	test("which rows, and how many, are written in the step (#664)", () => {
		expect(issues(patch)).toEqual([]);
		expect(issues(erase)).toEqual([]);
		for (const where of [{}, "$input.given", { literal: { listId: "a" } }]) {
			expect(issues({ ...erase, where })).toContain(
				`invalid_step@${at("where")}`,
			);
		}
		expect(issues({ ...erase, where: { or: "$input.given" } })).toContain(
			`invalid_where@${at("where/or")}`,
		);
		expect(
			issues({ ...erase, where: { or: [{ listId: "a" }, "$input.given"] } }),
		).toContain(`invalid_where@${at("where/or/1")}`);
		expect(issues({ ...erase, where: { nope: 1 } })).toEqual([
			`unknown_key@${at("where/nope")}`,
		]);
		for (const limit of [undefined, 0, 1.5, 10_001, "$input.listId"]) {
			expect(issues({ ...erase, limit }).join()).toContain("invalid_step");
		}
		// A whole object the input gives is no value of a text key.
		expect(issues({ ...erase, where: { listId: "$input.given" } })).not.toEqual(
			[],
		);
	});

	test("what they store is checked (#664)", () => {
		for (const [set, where] of [
			[{ listId: "b" }, "set/listId"],
			[{ code: "b" }, "set/code"],
			[{ nope: 1 }, "set/nope"],
		] as const) {
			expect(issues({ ...patch, set })).toEqual([
				`invalid_change_key@${at(where)}`,
			]);
		}
		expect(issues({ ...patch, set: { status: null } })).toEqual([
			`invalid_step@${at("set/status")}`,
		]);
		expect(issues({ ...patch, set: { status: "nope" } })).toHaveLength(1);
		const increment = {
			incrementMany: "tasks",
			where: { listId: "a" },
			limit: 5,
			as: "written",
		};
		expect(issues({ ...increment, by: { tries: 1 } })).toEqual([]);
		expect(issues({ ...increment, by: { status: 1 } })).toEqual([
			`invalid_change_key@${at("by/status")}`,
		]);
		expect(
			issues({ ...increment, by: { tries: "$input.listId" } }),
		).toHaveLength(1);
	});

	test("incrementMany keeps the multiples of a key, and refuses a fraction (#664)", () => {
		const by = (options: object, delta: unknown) =>
			issues(
				{
					incrementMany: "tasks",
					where: { listId: "a" },
					by: { tries: delta },
					limit: 5,
					as: "written",
				},
				{
					entity: {
						fields: {
							listId: "string",
							code: "string",
							status: "string",
							tries: { type: "number", with: options },
						},
					},
				},
			).filter((issue) => issue.endsWith(at("by/tries")));
		expect(by({ multipleOf: 5 }, 10)).toEqual([]);
		expect(by({ multipleOf: 5 }, 3)).toEqual([
			`invalid_step@${at("by/tries")}`,
		]);
		for (const delta of [0.01, 1]) {
			expect(by({ min: 0, multipleOf: 0.01 }, delta)).toEqual([
				`invalid_change_key@${at("by/tries")}`,
			]);
		}
	});

	test("what they would leave out is refused at the action (#664)", () => {
		const refused = "many_unavailable@repositories/Tasks/actions/0";
		const events = { onUpdate: "task.updated", onDelete: "task.deleted" };
		const declared = {
			spec: {
				events: {
					"task.updated": { payload: "Task" },
					"task.deleted": { payload: "Task" },
				},
			},
		};
		const of = (action: string, cycle: "onUpdate" | "onDelete") =>
			issues(action === "deleteMany" ? erase : patch, {
				...declared,
				entity: { events: { [cycle]: events[cycle] } },
				repository: { actions: [action] },
			});
		expect(of("patchMany", "onUpdate")).toContain(refused);
		expect(of("patchMany", "onDelete")).not.toContain(refused);
		expect(of("deleteMany", "onDelete")).toContain(refused);
		expect(of("deleteMany", "onUpdate")).not.toContain(refused);
		expect(
			issues(patch, {
				repository: { actions: ["patchMany"] },
				entity: {
					schemaVersion: 2,
					upgrade: { "2": { import: "./upgrade.ts#toTwo" } },
				},
			}),
		).toContain(refused);
		// The parent of another repository, whose rows it would leave behind.
		const parent = tasks([erase, ...answer], {
			repository: { actions: ["deleteMany"] },
		});
		expect(
			validateSpec({
				...parent,
				entities: {
					...parent.entities,
					Note: { fields: { taskId: "string" } },
				},
				repositories: {
					...parent.repositories,
					Notes: {
						entity: "Note",
						actions: ["create", "delete"],
						parents: { taskId: { repository: "Tasks", onDelete: "cascade" } },
					},
				},
			}).map(({ code, path }) => `${code}@${path.join("/")}`),
		).toContain(refused);
	});

	test("they are writes: no retry after one in a transaction (#664)", () => {
		const retry = { times: 1, when: ["RepositoryUniqueViolation"] };
		const spec = tasks([patch, { find: "tasks.findMany", retry }, ...answer]);
		expect(
			validateSpec({
				...spec,
				commands: {
					TaskCommand: { useCases: { work: "Work" }, transaction: true },
				},
			}).map(({ code }) => code),
		).toEqual(["retry_after_write"]);
		expect(
			specWarnings(
				tasks([
					{ find: "tasks.findMany", args: [{ limit: 1 }], as: "before" },
					{
						ensure: "equals",
						value: "$before.length",
						other: 1,
						error: "TooMany",
					},
					patch,
					...answer,
				]),
			).map(({ code }) => code),
		).toContain("read_then_write_without_transaction");
	});

	test("one that asks for no owner is told, and one that does is not (#664)", () => {
		const spec = (where: object, step: object = erase) => ({
			...tasks([{ ...step, where }, ...answer], {
				entity: { plugins: ["ownable"] },
			}),
			outputs: {
				Api: { commands: ["TaskCommand"], pipe: [{ transform: "select" }] },
			},
		});
		const told = (value: ReturnType<typeof spec>) => {
			const work = value.useCases?.Work as unknown as Record<string, unknown>;
			work.context = { fields: { userId: "string" } };
			work.access = { context: { userId: "subject" } };
			const { issues, notes } = checkSpec(value);
			expect(issues).toEqual([]);
			return notes.filter(({ code }) => code === "owner_not_declared");
		};
		for (const step of [erase, patch]) {
			expect(told(spec({ listId: "$input.listId" }, step))).toHaveLength(1);
			expect(told(spec({ status: "done" }, step))).toHaveLength(1);
			expect(
				told(
					spec(
						{ or: [{ ownerId: "$context.userId" }, { status: "done" }] },
						step,
					),
				),
			).toHaveLength(1);
			expect(
				told(
					spec({ ownerId: "$context.userId", listId: "$input.listId" }, step),
				),
			).toEqual([]);
		}
	});
});
