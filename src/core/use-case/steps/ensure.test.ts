import { describe, expect, test } from "bun:test";
import * as core from "../../../index";
import {
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	RepositoryEntityNotFound,
	repositoryOf,
} from "../../../index";
import { isDeclaredException } from "../../exception/exception";
import {
	InvalidCredentials,
	invalidStep,
	RUNNERS,
	type StepsRunner,
	sample,
	UserAlreadyExists,
} from "./steps.fixtures";

const Code = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Code",
	message: ({ code }: { code: number }) => `code ${code}`,
});

const passes = async (Case: ReturnType<StepsRunner["stepsCase"]>) =>
	(await new Case(sample).execute().then(
		() => true,
		() => false,
	)) as boolean;

describe.each(RUNNERS)("ensure, on %s", (_, { useCaseOf, stepsCase }) => {
	/** A use case that ensures `kind` of `value` (and `other`) and returns; `$nothing` is `undefined`. */
	function ensuring(
		kind: string,
		value: unknown,
		other?: unknown,
		extra: object = {},
	) {
		return stepsCase({
			errors: [InvalidCredentials, Code],
			steps: [
				{ run: "nothing", fn: () => undefined, as: "nothing" },
				{
					ensure: kind,
					value,
					...(other === undefined ? {} : { other }),
					error: InvalidCredentials,
					...extra,
				},
				{ return: {} },
			],
		});
	}

	test("exists and absent treat undefined and null alike", async () => {
		expect(await passes(ensuring("exists", "$input.name"))).toBe(true);
		expect(await passes(ensuring("exists", "$nothing"))).toBe(false);
		expect(await passes(ensuring("exists", { literal: null }))).toBe(false);
		expect(await passes(ensuring("absent", "$nothing"))).toBe(true);
		expect(await passes(ensuring("absent", "$input.name"))).toBe(false);
	});

	test("true and false are strict", async () => {
		expect(await passes(ensuring("true", true))).toBe(true);
		expect(await passes(ensuring("true", 1))).toBe(false);
		expect(await passes(ensuring("false", false))).toBe(true);
		expect(await passes(ensuring("false", null))).toBe(false);
	});

	test("equals and notEquals are structural, as in queries", async () => {
		expect(
			await passes(
				ensuring("equals", { a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }),
			),
		).toBe(true);
		expect(await passes(ensuring("equals", [1, 2], [2, 1]))).toBe(false);
		expect(await passes(ensuring("equals", "$input.name", "Ana"))).toBe(true);
		expect(await passes(ensuring("notEquals", "$input.name", "Bob"))).toBe(
			true,
		);
		expect(await passes(ensuring("notEquals", "Ana", "Ana"))).toBe(false);
	});

	test("failure throws the error with the use case as source and the resolved details", async () => {
		const Case = stepsCase({
			errors: [Code],
			steps: [
				{
					ensure: "false",
					value: true,
					error: Code,
					details: { code: 7 },
				},
				{ return: {} },
			],
		});
		const error = await new Case(sample).execute().catch((e) => e);
		expect(error.is(Code)).toBe(true);
		expect(error.source).toBe("Case");
		expect(error.find(Code).details).toEqual({ code: 7 });
		expect(error.message).toBe("code 7");
	});

	test("declaration rules", () => {
		const declare = (step: object, errors: unknown[] = [UserAlreadyExists]) =>
			invalidStep(() => stepsCase({ errors, steps: [step, { return: {} }] }));
		const ok = { value: 1, error: UserAlreadyExists };
		expect(declare({ ensure: "equals", ...ok })).toMatchObject({
			index: 0,
			code: "invalid_step",
		});
		expect(declare({ ensure: "exists", ...ok, other: 1 }).code).toBe(
			"invalid_step",
		);
		expect(declare({ ensure: "maybe", ...ok }).code).toBe("invalid_step");
		expect(declare({ ensure: "exists", ...ok }, []).code).toBe(
			"undeclared_error",
		);
		expect(declare({ ensure: "exists", value: 1, error: Error }).code).toBe(
			"undeclared_error",
		);
		expect(declare({ ensure: "exists", error: UserAlreadyExists }).code).toBe(
			"invalid_step",
		);
		expect(declare({ ensure: "exists", ...ok, extra: 1 }).code).toBe(
			"invalid_step",
		);
	});
	describe("ordering (#426)", () => {
		const capacity = 3;
		const guard = (sold: unknown, kind = "lessThan") =>
			ensuring(kind, sold, capacity);

		test("ensure lessThan refuses when count reaches capacity (#426)", async () => {
			expect(await passes(guard(2))).toBe(true);
			expect(await passes(guard(3))).toBe(false);
		});

		test("ensure lessThan keeps refusing after an oversell, where notEquals would pass (#426)", async () => {
			expect(await passes(guard(5))).toBe(false);
			expect(await passes(guard(5, "notEquals"))).toBe(true);
		});

		test("ensure atMost, atLeast and greaterThan compare numbers at the boundary (#426)", async () => {
			expect(await passes(ensuring("atMost", 3, 3))).toBe(true);
			expect(await passes(ensuring("atMost", 4, 3))).toBe(false);
			expect(await passes(ensuring("atLeast", 3, 3))).toBe(true);
			expect(await passes(ensuring("atLeast", 2, 3))).toBe(false);
			expect(await passes(ensuring("greaterThan", 4, 3))).toBe(true);
			expect(await passes(ensuring("greaterThan", 3, 3))).toBe(false);
			expect(await passes(ensuring("lessThan", -1.5, 0))).toBe(true);
		});

		test("ensure ordering kinds compare Dates by time (#426)", async () => {
			const at = (time: number) => ({
				run: `at${time}`,
				fn: () => new Date(time),
				as: `at${time}`,
			});
			const Case = (kind: string, value: string, other: string) =>
				stepsCase({
					errors: [InvalidCredentials],
					steps: [
						at(1000),
						at(2000),
						{ ensure: kind, value, other, error: InvalidCredentials },
						{ return: {} },
					],
				});
			expect(await passes(Case("lessThan", "$at1000", "$at2000"))).toBe(true);
			expect(await passes(Case("greaterThan", "$at1000", "$at2000"))).toBe(
				false,
			);
			expect(await passes(Case("atLeast", "$at2000", "$at2000"))).toBe(true);
			expect(await passes(Case("atMost", "$at2000", "$at1000"))).toBe(false);
		});

		test("ensure ordering kind with a non-comparable operand throws InvalidUseCaseStep invalid_comparison (#426)", async () => {
			const thrown = async (Case: ReturnType<StepsRunner["stepsCase"]>) =>
				new Case(sample).execute().then(
					() => undefined,
					(error) => error,
				);
			const operands: [unknown, unknown][] = [
				["$input.name", 3],
				[3, "$nothing"],
				[{ literal: null }, 3],
				[Number.NaN, 3],
				[3, Number.POSITIVE_INFINITY],
				[true, 1],
			];
			for (const [value, other] of operands) {
				const error = await thrown(ensuring("lessThan", value, other));
				expect(error?.name).toBe("InvalidUseCaseStep");
				expect(error.details).toMatchObject({
					index: 1,
					code: "invalid_comparison",
				});
			}
			const mixed = stepsCase({
				errors: [InvalidCredentials],
				steps: [
					{ run: "date", fn: () => new Date(0), as: "date" },
					{
						ensure: "atMost",
						value: "$date",
						other: 0,
						error: InvalidCredentials,
					},
					{ return: {} },
				],
			});
			const error = await thrown(mixed);
			expect(error?.name).toBe("InvalidUseCaseStep");
			expect(error.details.code).toBe("invalid_comparison");
			const invalidDate = stepsCase({
				errors: [InvalidCredentials],
				steps: [
					{ run: "bad", fn: () => new Date(Number.NaN), as: "bad" },
					{
						ensure: "atMost",
						value: "$bad",
						other: "$bad",
						error: InvalidCredentials,
					},
					{ return: {} },
				],
			});
			expect((await thrown(invalidDate)).details.code).toBe(
				"invalid_comparison",
			);
		});

		test("ordering ensure without other is rejected at declaration (#426)", () => {
			for (const kind of ["lessThan", "atMost", "atLeast", "greaterThan"]) {
				const details = invalidStep(() =>
					stepsCase({
						errors: [UserAlreadyExists],
						steps: [
							{ ensure: kind, value: 1, error: UserAlreadyExists },
							{ return: {} },
						],
					}),
				);
				expect(details).toMatchObject({ index: 0, code: "invalid_step" });
				expect(details.reason).toContain("needs other");
			}
		});

		test("find count with where plus ensure lessThan guards a sold-out event (#426)", async () => {
			const EventSoldOut = exceptionOf({
				layer: ExceptionLayers.UseCase,
				name: "EventSoldOut",
				message: "Sold out.",
			});
			class Ticket extends entityOf(
				blueprintOf((ctx) => ({ event: ctx.string, holder: ctx.string })),
			) {}
			const Tickets = repositoryOf({
				entity: Ticket,
				provider: inMemoryProvider(),
				actions: ["count", "create"],
			});
			class Buy extends useCaseOf({
				name: "Buy",
				blueprint: blueprintOf((ctx) => ({
					eventId: ctx.string,
					holder: ctx.string,
					capacity: ctx.integer,
				})),
				response: blueprintOf(() => ({ ticket: Ticket })),
				dependencies: { tickets: Tickets },
				errors: [EventSoldOut],
				strictSteps: true,
				steps: [
					{
						find: "tickets.count",
						args: [{ where: { event: "$input.eventId" } }],
						as: "sold",
					},
					{
						ensure: "lessThan",
						value: "$sold",
						other: "$input.capacity",
						error: EventSoldOut,
					},
					{
						build: Ticket,
						values: { event: "$input.eventId", holder: "$input.holder" },
						as: "ticket",
					},
					{ create: "tickets", value: "$ticket", as: "saved" },
					{ return: { ticket: "$saved" } },
				],
			}) {}
			await Tickets.create(new Ticket({ event: "other", holder: "x" }));
			const buy = (holder: string) =>
				new Buy({ eventId: "show", holder, capacity: 2 }).execute();
			await buy("a");
			await buy("b");
			const error = await buy("c").catch((e) => e);
			expect(error.is(EventSoldOut)).toBe(true);
			expect(await Tickets.count({ where: { event: "show" } })).toBe(2);
		});

		test("no core exception fails while building its own message (#460)", async () => {
			const exceptions = Object.values(core).filter(isDeclaredException);
			expect(exceptions.length).toBeGreaterThan(0);
			for (const CoreException of exceptions) {
				const Case = stepsCase({
					errors: [CoreException],
					steps: [
						{ run: "nothing", fn: () => undefined, as: "nothing" },
						{ ensure: "exists", value: "$nothing", error: CoreException },
						{ return: {} },
					],
				});
				const error = await new Case(sample).execute().catch((e) => e);
				expect(error).toBeInstanceOf(CoreException);
				expect(typeof (error as Error).message).toBe("string");
			}
		});

		test("RepositoryEntityNotFound keeps its formatted message with details (#460)", async () => {
			const WithDetails = stepsCase({
				errors: [RepositoryEntityNotFound],
				steps: [
					{ run: "nothing", fn: () => undefined, as: "nothing" },
					{
						ensure: "exists",
						value: "$nothing",
						error: RepositoryEntityNotFound,
						details: { id: "42" },
					},
					{ return: {} },
				],
			});
			const withDetails = await new WithDetails(sample)
				.execute()
				.catch((e) => e);
			expect(withDetails).toBeInstanceOf(RepositoryEntityNotFound);
			expect((withDetails as Error).message).toContain("42");

			const WithoutDetails = stepsCase({
				errors: [RepositoryEntityNotFound],
				steps: [
					{ run: "nothing", fn: () => undefined, as: "nothing" },
					{
						ensure: "exists",
						value: "$nothing",
						error: RepositoryEntityNotFound,
					},
					{ return: {} },
				],
			});
			const withoutDetails = await new WithoutDetails(sample)
				.execute()
				.catch((e) => e);
			expect(withoutDetails).toBeInstanceOf(RepositoryEntityNotFound);
			expect((withoutDetails as Error).message).toBe(
				"RepositoryEntityNotFound",
			);
		});
	});
});
