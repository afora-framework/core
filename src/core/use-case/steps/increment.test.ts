import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../../../index";
import { Empty, invalidStep, RUNNERS } from "./steps.fixtures";

const NoCounter = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoCounter",
	message: "There is no counter.",
});

class Counter extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		metric: ctx.string,
		used: ctx.integer,
		cost: ctx.number,
		tags: ctx.list.string,
	})),
	{ change: ["used", "cost", "metric"] },
) {}

/** The counters of a tenant, on a provider of their own. */
const countersOf = (options: object = {}) =>
	repositoryOf({
		entity: Counter,
		provider: inMemoryProvider(),
		actions: ["findById", "create", "increment"],
		...options,
	});

const ID = "0192f0c1-0000-7000-8000-000000000001";
const fresh = {
	tenantId: "$input.tenant",
	metric: "builds",
	cost: 0,
	tags: ["new"],
};
const Input = blueprintOf((ctx) => ({
	id: ctx.string,
	tenant: ctx.string,
	n: ctx.optional.integer,
}));

describe.each(RUNNERS)("increment, on %s", (_, { stepsCase }) => {
	const counting = (
		Counters: unknown,
		step: object = {},
		before: readonly object[] = [],
	) =>
		stepsCase({
			blueprint: Input,
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			dependencies: { counters: Counters },
			errors: [NoCounter],
			response: blueprintOf(() => ({ counter: Counter })),
			steps: [
				...before,
				{
					increment: "counters",
					id: "$input.id",
					by: { used: 1 },
					...step,
					as: "counter",
				},
				{ return: { counter: "$counter" } },
			],
		});
	const run = async (
		Case: ReturnType<typeof counting>,
		input: object = {},
		tenantId = "a",
	) => {
		const { counter } = await new Case(
			{ id: ID, tenant: "a", ...input },
			{ context: { tenantId } },
		).execute();
		return counter as Counter;
	};

	test("it adds to the stored entity, by number and by reference, and binds it (#605)", async () => {
		const Counters = countersOf();
		const Case = counting(Counters, {
			by: { used: "$input.n", cost: { expr: { coalesce: [0.5] } } },
			create: fresh,
		});
		expect((await run(Case, { n: 2 })).used).toBe(2);
		const counter = await run(Case, { n: 3 });
		expect([counter.used, counter.cost]).toEqual([5, 1]);
		expect((await Counters.findById(ID as never))?.used).toBe(5);
	});

	test("concurrent calls lose nothing, and create the row once (#605)", async () => {
		const Counters = countersOf();
		const Case = counting(Counters, { create: fresh });
		await Promise.all(Array.from({ length: 25 }, () => run(Case)));
		expect((await Counters.findById(ID as never))?.used).toBe(25);
	});

	test("without create, a missing row is RepositoryEntityNotFound, which catch maps (#605)", async () => {
		const nameOf = (Case: ReturnType<typeof counting>) =>
			run(Case).catch((error: Error) => error.name);
		expect(await nameOf(counting(countersOf()))).toBe(
			"RepositoryEntityNotFound",
		);
		expect(
			await nameOf(
				counting(countersOf(), {
					catch: { RepositoryEntityNotFound: NoCounter },
					retry: { times: 1, when: ["RepositoryEntityNotFound"] },
				}),
			),
		).toBe("NoCounter");
	});

	test("the difference of two decimals is added, written in the step or not (#605)", async () => {
		const Price = entityOf(
			blueprintOf((ctx) => ({
				value: ctx.number.with({ multipleOf: 0.01 }),
			})),
			{ name: "Price", change: ["value"] },
		);
		const Prices = repositoryOf({
			entity: Price,
			provider: inMemoryProvider(),
			actions: ["create", "increment", "findById"],
		});
		const { id } = await Prices.create({ value: 1 });
		for (const value of [1.01 - 1, "$input.n"]) {
			const Raise = useCaseOf({
				name: "Raise",
				blueprint: blueprintOf((ctx) => ({ n: ctx.number })),
				response: blueprintOf((ctx) => ({ value: ctx.number })),
				dependencies: { prices: Prices },
				steps: [
					{ increment: "prices", id: String(id), by: { value }, as: "price" },
					{ return: { value: "$price.value" } },
				],
			});
			await new Raise({ n: 1.01 - 1 }).execute();
		}
		expect((await Prices.findById(id))?.value).toBeCloseTo(1.02);
	});

	test("a reference that gives a fraction to an integer writes nothing (#605)", async () => {
		const Counters = countersOf();
		const Case = counting(Counters, {
			by: { used: { expr: { coalesce: ["$input.n", 0.5] } } },
			create: fresh,
		});
		await run(Case, { n: 1 });
		await expect(run(Case)).rejects.toMatchObject({
			name: "InvalidRepositoryIncrement",
		});
		expect((await Counters.findById(ID as never))?.used).toBe(1);
	});

	test("a scoped repository keeps the tenant (#605)", async () => {
		const Counters = countersOf({
			scope: { key: "tenantId", context: "tenantId" },
		});
		const { tenantId: _tenant, ...create } = fresh;
		const Case = counting(Counters, { create });
		expect((await run(Case)).tenantId).toBe("a");
		expect((await run(Case)).used).toBe(2);
		await expect(run(Case, {}, "b")).rejects.toThrow();
		expect((await run(Case)).used).toBe(3);
	});

	test("it is a write: no retry after it in a transaction (#605)", async () => {
		const provider = inMemoryProvider();
		const Counters = countersOf({ provider });
		const Count = counting(Counters, {
			create: fresh,
			retry: { times: 1, when: ["RepositoryUniqueViolation"] },
		});
		const Twice = counting(
			Counters,
			{ retry: { times: 1, when: ["RepositoryUniqueViolation"] } },
			[
				{
					increment: "counters",
					id: "$input.id",
					by: { used: 1 },
					create: fresh,
				},
			],
		);
		const Counting = commandOf({
			name: "Counting",
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			useCases: { count: Count, twice: Twice } as never,
			transaction: true,
		});
		const call = (operation: string) =>
			(
				Counting as unknown as {
					run(...args: unknown[]): Promise<{ counter: Counter }>;
				}
			).run(operation, { id: ID, tenant: "a" }, { context: { tenantId: "a" } });
		expect((await call("count")).counter.used).toBe(1);
		await expect(call("twice")).rejects.toMatchObject({
			details: { code: "retry_unavailable" },
		});
		expect((await Counters.findById(ID as never))?.used).toBe(1);
	});

	test("it adds to a row a find holds and a patch changes, in one transaction (#605, #606, #608)", async () => {
		const provider = inMemoryProvider();
		const Counters = countersOf({
			provider,
			actions: ["findById", "create", "increment", "patch"],
		});
		const Case = counting(Counters, {}, [
			{ find: "counters.findById", args: ["$input.id"], lock: true, as: "row" },
			{ ensure: "exists", value: "$row", error: NoCounter },
			{ ensure: "lessThan", value: "$row.used", other: 3, error: NoCounter },
			{ patch: "counters", id: "$row.id", set: { metric: "seen" }, as: "seen" },
			{ ensure: "exists", value: "$seen", error: NoCounter },
		]);
		const Counting = commandOf({
			name: "Counting",
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			useCases: { create: counting(Counters, { create: fresh }), count: Case },
			transaction: true,
		} as never) as unknown as {
			run(...args: unknown[]): Promise<unknown>;
		};
		const call = (operation: string) =>
			Counting.run(
				operation,
				{ id: ID, tenant: "a" },
				{ context: { tenantId: "a" } },
			);
		await call("create");
		const calls = await Promise.allSettled(
			Array.from({ length: 6 }, () => call("count")),
		);
		expect(calls.filter(({ status }) => status === "fulfilled")).toHaveLength(
			2,
		);
		const stored = await Counters.findById(ID as never);
		expect([stored?.used, stored?.metric]).toEqual([3, "seen"]);
		expect(invalidStep(() => counting(Counters, { lock: true })).code).toBe(
			"invalid_step",
		);
	});

	test("what is wrong in one is refused when declared (#605)", () => {
		const refused = (step: object, Counters: unknown = countersOf()) =>
			invalidStep(() => counting(Counters, step));
		expect(refused({}, countersOf({ actions: ["findById"] })).code).toBe(
			"unknown_action",
		);
		for (const key of ["tags", "metric", "tenantId", "nope"]) {
			expect(refused({ by: { [key]: 1 } })).toMatchObject({
				code: "invalid_change_key",
				pointer: `/by/${key}`,
			} as never);
		}
		for (const by of [{}, 1, "$input", { used: "1" }, { used: null }]) {
			expect(refused({ by }).code).toBe("invalid_step");
		}
		expect(refused({ by: { cost: 0.5, used: 1.5 } })).toMatchObject({
			code: "invalid_step",
			pointer: "/by/used",
			reason:
				'increment.by cannot add 1.5 to "used": Expected an integer. At /by/used.',
		} as never);
		for (const create of [
			"counter",
			[],
			{ literal: 1 },
			{ expr: { coalesce: ["$input.n", 1] } },
		]) {
			expect(refused({ create }).code).toBe("invalid_step");
		}
		expect(refused({ create: { metric: "$nope" } }).code).toBe(
			"unbound_reference",
		);
		expect(refused({ value: 1 }).code).toBe("invalid_step");
		expect(refused({ find: "counters.findById" })).toMatchObject({
			code: "unknown_step",
			reason: "A step has one kind, found find and increment.",
		} as never);
	});
});

test("describe() gives an increment as data (#605)", () => {
	const step = {
		increment: "counters",
		id: "$input.id",
		by: { used: 1 },
		create: { tenantId: "a", metric: "builds", cost: 0, tags: [] },
	} as const;
	const Counters = countersOf();
	const Count = useCaseOf({
		name: "Count",
		blueprint: Input,
		response: Empty,
		dependencies: { counters: Counters },
		steps: [step, { return: {} }],
	});
	const described = applicationOf({
		name: "counting",
		entities: { Counter },
		repositories: { Counters },
		useCases: { Count },
	}).describe();
	expect(described.useCases.Count?.implementation).toEqual({
		kind: "steps",
		steps: [step, { return: {} }],
	});
});

test("strictSteps types an increment (#605)", async () => {
	const base = {
		blueprint: Input,
		response: blueprintOf((ctx) => ({ used: ctx.integer })),
		dependencies: { counters: countersOf() },
		strictSteps: true,
	} as const;
	class Count extends useCaseOf({
		...base,
		name: "Count",
		steps: [
			{
				increment: "counters",
				id: "$input.id",
				by: { used: 1, cost: { expr: { coalesce: ["$input.n", 1] } } },
				create: { tenantId: "$input.tenant", metric: "builds", tags: [] },
				as: "counter",
			},
			{ return: { used: "$counter.used" } },
		],
	}) {}
	expect((await Count.run({ id: ID, tenant: "a" })).used).toBe(1);

	// Declared, not called: the runtime would refuse some of them too.
	const wrong = () => [
		useCaseOf({
			...base,
			name: "NotANumberKey",
			steps: [
				// @ts-expect-error: metric is a text
				{ increment: "counters", id: "$input.id", by: { metric: 1 }, as: "c" },
				{ return: { used: 1 } },
			],
		}),
		useCaseOf({
			...base,
			name: "NotANumber",
			steps: [
				{
					increment: "counters",
					id: "$input.id",
					// @ts-expect-error: tenant is a text
					by: { used: "$input.tenant" },
				},
				{ return: { used: 1 } },
			],
		}),
		useCaseOf({
			...base,
			name: "MissingKey",
			steps: [
				{
					increment: "counters",
					id: "$input.id",
					by: { used: 1 },
					// @ts-expect-error: tenantId and tags are required
					create: { metric: "builds" },
				},
				{ return: { used: 1 } },
			],
		}),
	];
	expect(typeof wrong).toBe("function");
});
