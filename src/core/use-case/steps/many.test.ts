import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	RepositoryLimitExceeded,
	repositoryOf,
	useCaseOf,
} from "../../../index";
import { invalidStep, RUNNERS } from "./steps.fixtures";

/* The steps `patchMany`, `incrementMany` and `deleteMany` (#664). */

class Task extends entityOf(
	blueprintOf((ctx) => ({
		list: ctx.string,
		code: ctx.string,
		status: ctx.string,
		tries: ctx.optional.integer,
	})),
	{ name: "Task", unique: ["code"], change: ["status", "tries", "code"] },
) {}

const TooMany = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TooMany",
	message: "Too many.",
});
const make = () =>
	repositoryOf({
		entity: Task,
		actions: ["create", "findMany", "patchMany", "incrementMany", "deleteMany"],
	});
const Input = blueprintOf((ctx) => ({
	list: ctx.optional.string,
	given: ctx.optional.json,
	by: ctx.optional.integer,
}));
const Done = blueprintOf((ctx) => ({ count: ctx.integer }));

const declaration = (tasks: ReturnType<typeof make>, step: object) =>
	({
		blueprint: Input,
		dependencies: { tasks },
		response: Done,
		errors: [TooMany],
		steps: [
			{ where: { list: "$input.list" }, limit: 2, as: "written", ...step },
			{ return: { count: "$written.count" } },
		],
	}) as never;

const PATCH = { patchMany: "tasks", set: { status: "done" } };

describe.each(RUNNERS)(
	"the steps over many rows, on %s",
	(_, { stepsCase }) => {
		const seeded = async () => {
			const tasks = make();
			for (const [index, list] of ["a", "a", "b", "c", "c", "c"].entries()) {
				await tasks.create(
					new Task({ list, code: `c${index}`, status: "open", tries: 1 }),
				);
			}
			return tasks;
		};
		const run = (
			tasks: ReturnType<typeof make>,
			step: object,
			input: object,
		) => {
			const UseCase = stepsCase(declaration(tasks, step)) as unknown as new (
				input: object,
			) => { execute(): Promise<unknown> };
			return new UseCase(input).execute();
		};
		const stored = async (tasks: ReturnType<typeof make>) =>
			(await tasks.findMany()).map(
				({ list, status, tries }) => `${list} ${status} ${tries}`,
			);

		test("each writes every row that matches and gives how many (#664)", async () => {
			const tasks = await seeded();
			expect(await run(tasks, PATCH, { list: "a" })).toEqual({ count: 2 });
			expect(
				await run(
					tasks,
					{ incrementMany: "tasks", by: { tries: "$input.by" } },
					{ list: "b", by: 4 },
				),
			).toEqual({ count: 1 });
			expect((await stored(tasks)).slice(0, 3)).toEqual([
				"a done 1",
				"a done 1",
				"b open 5",
			]);
			expect(
				await run(
					tasks,
					{
						deleteMany: "tasks",
						where: { or: [{ list: "$input.list" }, { tries: { gt: 4 } }] },
						limit: 3,
					},
					{ list: "a" },
				),
			).toEqual({ count: 3 });
			expect(await stored(tasks)).toHaveLength(3);
		});

		test("past the limit none is written, and catch maps it (#664)", async () => {
			const tasks = await seeded();
			await expect(run(tasks, PATCH, { list: "c" })).rejects.toBeInstanceOf(
				RepositoryLimitExceeded,
			);
			await expect(
				run(
					tasks,
					{
						deleteMany: "tasks",
						catch: { RepositoryLimitExceeded: TooMany },
					},
					{ list: "c" },
				),
			).rejects.toBeInstanceOf(TooMany);
			expect(await stored(tasks)).toHaveLength(6);
			expect((await stored(tasks)).join()).not.toContain("done");
		});

		test("a value left out matches nothing, and one given is never an operator (#664)", async () => {
			const tasks = await seeded();
			for (const where of [
				{ list: "$input.list" },
				{ list: { not: "$input.list" } },
				{ or: [{ list: "$input.list" }] },
				{ list: { in: "$input.given" } },
			]) {
				expect(
					await run(tasks, { deleteMany: "tasks", where, limit: 100 }, {}),
				).toEqual({ count: 0 });
			}
			await expect(
				run(
					tasks,
					{ deleteMany: "tasks", where: { list: "$input.given" }, limit: 100 },
					{ given: { not: "z" } },
				),
			).rejects.toThrow("must be a value, not an object");
			expect(await stored(tasks)).toHaveLength(6);
		});
	},
);

test("which rows, and how many, are written in the step (#664)", () => {
	const refused = (step: object) =>
		invalidStep(() =>
			useCaseOf({
				name: "Case",
				...(declaration(make(), step) as object),
			} as never),
		);
	const erase = { deleteMany: "tasks" };
	for (const where of [
		undefined,
		{},
		"$input.given",
		{ literal: { list: "a" } },
		{ expr: { coalesce: ["$input.given", null] } },
		{ or: "$input.given" },
		{ or: ["$input.given"] },
		{ or: [{ list: "a" }, {}] },
		{ nope: 1 },
		{ or: [{ nope: 1 }] },
	]) {
		expect(refused({ ...erase, where })).toBeDefined();
	}
	for (const limit of [undefined, 0, 10_001, 1.5, "$input.by"]) {
		expect(refused({ ...erase, limit })).toBeDefined();
	}
	expect(refused({ ...PATCH, set: { list: "b" } })).toBeDefined();
	expect(refused({ ...PATCH, set: { code: "b" } })).toBeDefined();
	expect(refused({ ...PATCH, set: {} })).toBeDefined();
	expect(refused({ incrementMany: "tasks", by: { status: 1 } })).toBeDefined();
	expect(refused({ ...erase, id: "$input.list" })).toBeDefined();
	expect(refused({ patchMany: "nope", set: { status: "x" } })).toBeDefined();
	expect(() =>
		useCaseOf({
			name: "Case",
			...(declaration(make(), erase) as object),
		} as never),
	).not.toThrow();
});

test("a step adds only what keeps a multiple, given in it or by a reference (#664)", async () => {
	class Item extends entityOf(
		blueprintOf((ctx) => ({
			list: ctx.string,
			packs: ctx.integer.with({ multipleOf: 5 }),
			cents: ctx.number.with({ multipleOf: 0.01 }),
		})),
		{ name: "Item", change: ["packs", "cents"] },
	) {}
	const Items = repositoryOf({
		entity: Item,
		actions: ["create", "findMany", "incrementMany"],
	});
	await Items.create(new Item({ list: "a", packs: 5, cents: 0.12 }));
	const step = (by: object) =>
		useCaseOf({
			name: "Case",
			...(declaration(Items as never, {
				incrementMany: "tasks",
				by,
			}) as object),
		} as never) as unknown as new (
			input: object,
		) => { execute(): Promise<unknown> };
	expect(() => step({ packs: 3 })).toThrow("multiple of 5");
	expect(() => step({ cents: -0.1 })).toThrow("write each entity");
	expect(() => step({ cents: "$input.by" })).toThrow("write each entity");
	const Case = step({ packs: "$input.by" });
	const failed = await new Case({ list: "a", by: 3 })
		.execute()
		.catch((error) => error);
	expect((failed as Error).name).toBe("InvalidRepositoryIncrement");
	expect(await new Case({ list: "a", by: 10 }).execute()).toEqual({ count: 1 });
	expect((await Items.findMany()).map(({ packs }) => packs)).toEqual([15]);
});

test("strictSteps checks the values of the step (#664)", () => {
	const Text = blueprintOf((ctx) => ({ list: ctx.string, n: ctx.integer }));
	const base = {
		blueprint: Text,
		response: Done,
		dependencies: { tasks: make() },
		strictSteps: true,
	} as const;
	const answer = { return: { count: "$written.count" } } as const;
	const right = () =>
		useCaseOf({
			...base,
			name: "Right",
			steps: [
				{
					patchMany: "tasks",
					where: { list: "$input.list", tries: { gte: "$input.n" } },
					set: { status: "$input.list", tries: null },
					limit: 5,
					as: "written",
				},
				answer,
			],
		});
	const wrong = () =>
		useCaseOf({
			...base,
			name: "Wrong",
			steps: [
				{
					incrementMany: "tasks",
					where: { list: "$input.list" },
					// @ts-expect-error a text is not added
					by: { tries: "$input.list" },
					limit: 5,
					as: "written",
				},
				answer,
			],
		});
	const unknown = () =>
		useCaseOf({
			...base,
			name: "Unknown",
			steps: [
				{
					deleteMany: "tasks",
					// @ts-expect-error the input has no such key
					where: { list: "$input.nope" },
					limit: 5,
					as: "written",
				},
				answer,
			],
		});
	expect([right, wrong, unknown]).toHaveLength(3);
});
