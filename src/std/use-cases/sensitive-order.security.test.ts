import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	Password,
	repositoryOf,
	useCaseOf,
} from "../../index";

// An order tells the values it goes by, masked or not.

class Person extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		salary: ctx.integer,
		pin: ctx.password,
	})),
	{ name: "Person", sensitive: ["salary"] },
) {}
const HASH = (await Password.hash("Demo@123")).value as string;
const SENSITIVE = ["salary", "pin"];
const People = repositoryOf({
	entity: Person,
	provider: inMemoryProvider(),
	actions: ["create", "findMany", "findPage"],
});
for (const [name, salary] of [
	["b", 2],
	["c", 3],
	["a", 1],
] as const) {
	await People.create(new Person({ name, salary, pin: HASH }));
}
const namesOf = (people: readonly { readonly name: string }[]) =>
	people.map(({ name }) => name).join("");
/** The error of `work`, thrown or rejected. */
const errorOf = async (work: () => unknown) => {
	try {
		await work();
	} catch (error) {
		return error as Error & { details: Record<string, unknown> };
	}
	return undefined;
};

/** A use case that reads by `args`, over an input of `sort`. */
const reading = (action: string, args: unknown) =>
	useCaseOf({
		name: "Read",
		dependencies: { people: People },
		blueprint: blueprintOf((ctx) => ({ sort: ctx.json })),
		response: blueprintOf(() => ({ items: listOf(Person) })),
		steps: [
			{ find: `people.${action}`, args, as: "found" },
			{ return: { items: action === "findPage" ? "$found.items" : "$found" } },
		],
	} as never) as unknown as {
		run(input: object): Promise<{ items: { name: string }[] }>;
	};

describe("SEC-124: no order a caller sees goes by a sensitive key", () => {
	test("SEC-124: list refuses one when it is declared", async () => {
		const listing = (key: string) => () =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					list: ctx.list(People, { orderBy: [{ key }] as never }),
				}),
			});
		for (const key of SENSITIVE) {
			expect((await errorOf(listing(key)))?.message).toContain(
				`orderBy "${key}" must be a key that is not sensitive`,
			);
		}
		expect(await errorOf(listing("name"))).toBeUndefined();
	});

	for (const action of ["findMany", "findPage"]) {
		test(`SEC-124: a step refuses one written for ${action} when it is declared`, async () => {
			for (const key of SENSITIVE) {
				const error = await errorOf(() =>
					reading(action, [{ orderBy: [{ key: "name" }, { key }] }]),
				);
				expect(error?.name).toBe("InvalidUseCaseStep");
				expect(String(error?.details.reason)).toContain(
					`"${key}" is sensitive`,
				);
			}
		});

		test(`SEC-124: a step refuses one the input gives to ${action}, as invalid input`, async () => {
			for (const [args, wrap] of [
				[[{ orderBy: [{ key: "$input.sort" }] }], (key: string) => key],
				[[{ orderBy: ["$input.sort"] }], (key: string) => ({ key })],
				[[{ orderBy: "$input.sort" }], (key: string) => [{ key }]],
				[["$input.sort"], (key: string) => ({ orderBy: [{ key }] })],
				["$input.sort", (key: string) => [{ orderBy: [{ key }] }]],
			] as const) {
				const Read = reading(action, args);
				for (const key of SENSITIVE) {
					const error = await errorOf(() => Read.run({ sort: wrap(key) }));
					expect(error?.name).toBe("InvalidUseCaseInput");
					expect(error?.message).toContain('"sort" cannot order by');
				}
				const { items } = await Read.run({ sort: wrap("name") });
				expect(namesOf(items)).toBe("abc");
			}
		});
	}

	test("SEC-124: code that calls the repository orders by what it wants", async () => {
		const orderBy = [{ key: "salary", direction: "desc" }] as const;
		expect(namesOf(await People.findMany({ orderBy }))).toBe("cba");
		expect(namesOf((await People.findPage({ orderBy })).items)).toBe("cba");
	});
});
