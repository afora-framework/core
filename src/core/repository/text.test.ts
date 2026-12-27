import { describe, expect, test } from "bun:test";
import { applicationOf, useCaseOf } from "../../index";
import { blueprintOf } from "../../std/blueprint";
import { entityOf } from "../../std/entity";
import { spyProvider } from "../../testing";
import { parseWhere } from "./conditions";
import { foldText, prefixRangeOf } from "./fold";
import { inMemoryProvider } from "./in-memory";
import { planQuery } from "./plan";
import { repositoryOf } from "./repository";
import type { RepositoryWhere } from "./types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "./types/repository.interface";

class Person extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		nick: ctx.optional.string,
		city: ctx.string,
		email: ctx.email,
		age: ctx.optional.integer,
		born: ctx.optional.date,
		role: ctx.optional.string,
		secret: ctx.optional.string,
	})),
	{ unique: ["email"], sensitive: ["secret"], change: ["name"] },
) {}

const indexes = {
	byCityName: { where: ["city"], startsWith: "name" },
	byName: { where: [], startsWith: "name" },
	byCityNick: { where: ["city"], orderBy: "nick" },
} as const;

const peopleOf = (options: object = {}) =>
	repositoryOf({
		entity: Person,
		provider: inMemoryProvider(),
		actions: ["create", "findMany", "count", "exists", "explain", "patch"],
		text: ["name", "nick", "email"],
		indexes,
		...options,
	});
type People = ReturnType<typeof peopleOf>;

let made = 0;
const add = async (people: People, ...names: string[]) => {
	for (const name of names) {
		made += 1;
		await people.create({ name, city: "x", email: `p${made}@x.dev` });
	}
};
const namesOf = async (people: People, where: RepositoryWhere<typeof Person>) =>
	(await people.findMany({ where })).map(({ name }) => name);
const reasonOf = async (work: Promise<unknown>): Promise<string> => {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	return String(
		(error as { details?: { reason?: string } } | undefined)?.details?.reason,
	);
};

describe("foldText", () => {
	test("takes off case and accents of Latin, Greek and Cyrillic (#660)", () => {
		for (const [text, folded] of [
			["São João", "sao joao"],
			["ÀÉÎÕÜ Çñ", "aeiou cn"],
			["Straße", "strasse"],
			["STRASSE", "strasse"],
			["ẞ", "ss"],
			["İstanbul", "istanbul"],
			["ISTANBUL", "istanbul"],
			["ısı", "isi"],
			["Ørsted Łódź Đorđe", "orsted lodz dorde"],
			["Æsir Œuvre", "aesir oeuvre"],
			["ΟΔΟΣ", "οδοσ"],
			["οδός", "οδοσ"],
			["Ёлка", "елка"],
			["Ｚ", "ｚ"],
			["100% a_b\\c", "100% a_b\\c"],
			["", ""],
		] as const) {
			expect(foldText(text)).toBe(folded);
		}
	});

	test("composed and combining forms are the same, and folding twice changes nothing (#660)", () => {
		for (const text of [
			"é",
			"が",
			"한글",
			"Ångström",
			"ệ",
			"ǖ",
			"İ",
			"ß̈",
			"ạ̈",
			"हिन्दी",
			"\u{1F600}é",
		]) {
			const folded = foldText(text);
			expect(foldText(text.normalize("NFD"))).toBe(folded);
			expect(foldText(text.normalize("NFC"))).toBe(folded);
			expect(foldText(folded)).toBe(folded);
			expect(folded).toBe(folded.normalize("NFC"));
		}
	});

	test("keeps the marks that tell letters of other scripts apart (#660)", () => {
		expect(foldText("が")).toBe("が");
		expect(foldText("が")).not.toBe(foldText("か"));
		expect(foldText("한글")).toBe("한글");
		expect(foldText("हिन्दी")).toBe("हिन्दी".normalize("NFC"));
		expect(foldText("שָׁלוֹם")).toBe("שָׁלוֹם".normalize("NFC"));
	});

	test("the range of a prefix holds the texts that start with it, and no other (#660)", () => {
		const inside = (prefix: string, text: string) => {
			const { lower, upper } = prefixRangeOf(prefix);
			const points = (value: unknown) =>
				Array.from(value as string, (one) =>
					(one.codePointAt(0) as number).toString(16).padStart(6, "0"),
				).join();
			return (
				points(text) >= points(lower?.value) &&
				(upper === undefined || points(text) < points(upper.value))
			);
		};
		const last = "\u{10ffff}";
		const texts = [
			"a",
			"ab",
			"b",
			"az",
			`a${last}`,
			`a${last}z`,
			last,
			"\ud7ff",
			"\ue000",
			"\ud7ffx",
			"\u{1F600}",
			"\u{1F601}",
		];
		for (const prefix of texts) {
			for (const text of [...texts, ""]) {
				expect([prefix, text, inside(prefix, text)]).toEqual([
					prefix,
					text,
					text.startsWith(prefix),
				]);
			}
		}
		expect(prefixRangeOf(last).upper).toBeUndefined();
	});
});

describe("startsWith and contains in a where", () => {
	test("find a text regardless of case and accents (#660)", async () => {
		const people = peopleOf();
		await add(people, "São Paulo", "sao tome", "SAÕ", "Porto", "O são");
		expect(await namesOf(people, { name: { startsWith: "SÃO" } })).toEqual([
			"São Paulo",
			"sao tome",
			"SAÕ",
		]);
		expect(await namesOf(people, { name: { contains: "são" } })).toEqual([
			"São Paulo",
			"sao tome",
			"SAÕ",
			"O são",
		]);
		expect(await people.count({ where: { name: { contains: "ORT" } } })).toBe(
			1,
		);
		// No value starts with anything: a missing one meets neither.
		expect(await namesOf(people, { nick: { contains: "a" } })).toEqual([]);
		expect(
			await namesOf(people, { name: { startsWith: undefined as never } }),
		).toEqual([]);
	});

	test("exact compares what is stored, on any text key (#660)", async () => {
		const people = peopleOf({ text: undefined, indexes: {} });
		await add(people, "São", "são", "sao");
		expect(
			await namesOf(people, { name: { startsWith: "Sã", exact: true } }),
		).toEqual(["São"]);
		expect(
			await namesOf(people, { city: { contains: "X", exact: true } }),
		).toEqual([]);
	});

	test("the signs of a pattern are texts like any other (#660)", async () => {
		const people = peopleOf();
		await add(people, "100%", "100 a", "a_b", "axb", "c\\d", "cd", "[a]", "*");
		for (const [text, found] of [
			["100%", ["100%"]],
			["a_", ["a_b"]],
			["\\", ["c\\d"]],
			["[", ["[a]"]],
			["*", ["*"]],
			["%", ["100%"]],
		] as const) {
			expect(await namesOf(people, { name: { contains: text } })).toEqual([
				...found,
			]);
		}
	});

	test("go inside an or, and beside a range of another key (#660)", async () => {
		const people = peopleOf();
		await add(people, "Ana", "Bia", "Caio");
		expect(
			await namesOf(people, {
				or: [{ name: { startsWith: "a" } }, { name: { contains: "IO" } }],
				city: { gte: "x" },
			}),
		).toEqual(["Ana", "Caio"]);
	});

	test("what is no search is refused before anything is read (#660)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const people = peopleOf({ provider: spy });
		for (const [where, expected] of [
			[{ name: { contains: "" } }, "a text that is not empty"],
			[{ name: { startsWith: "\u0301\u0303" } }, "more than accents"],
			[{ name: { contains: "a".repeat(201) } }, "at most 200"],
			[{ name: { contains: 1 } }, "a text that is not empty"],
			[{ name: { contains: "a\0" } }, "NUL"],
			[{ name: { contains: "\ud800" } }, "surrogate"],
			[{ name: { contains: "a", startsWith: "a" } }, "one of startsWith or"],
			[{ name: { contains: "a", gt: "a" } }, 'goes with no "gt"'],
			[{ name: { contains: "a", not: "a" } }, "no other operator"],
			[{ name: { contains: "a", exact: "yes" } }, "true or false"],
			[{ name: { exact: true } }, "one of startsWith or"],
			[{ age: { contains: "1" } }, "is no text"],
			[{ born: { startsWith: "2027" } }, "is no text"],
			[{ secret: { contains: "a" } }, "sensitive"],
			[{ secret: { contains: "a", exact: true } }, "sensitive"],
			[{ city: { contains: "a" } }, 'text: ["city"]'],
			[{ or: [{ city: { startsWith: "a" } }] }, 'text: ["city"]'],
		] as const) {
			for (const read of ["findMany", "count", "exists", "explain"] as const) {
				expect(
					await reasonOf(people[read]({ where } as never) as Promise<unknown>),
				).toContain(expected);
			}
		}
		expect(
			await reasonOf(
				people.patch(
					"0190a6a0-0000-7000-8000-00000000000a",
					{ name: "b" },
					{ where: { name: { startsWith: "a" } } as never },
				),
			),
		).not.toBe("undefined");
		expect(spy.calls("Person")).toEqual([]);
	});

	test("a provider that does not serve them refuses before it reads (#660)", async () => {
		const memory = inMemoryProvider();
		const spy = spyProvider({
			...memory,
			capabilities: { ...memory.capabilities, operators: ["startsWith"] },
		} as IRepositoryProvider);
		const people = peopleOf({ provider: spy });
		expect(await namesOf(people, { name: { startsWith: "a" } })).toEqual([]);
		const before = spy.calls("Person").length;
		expect(
			await reasonOf(people.findMany({ where: { name: { contains: "a" } } })),
		).toContain('"contains"');
		expect(spy.calls("Person")).toHaveLength(before);
	});

	test("are typed for a text alone (#660)", () => {
		const where: RepositoryWhere<typeof Person> = {
			name: { startsWith: "a", exact: true },
			email: { contains: "x" },
		};
		// @ts-expect-error: a number is no text
		const number: RepositoryWhere<typeof Person> = { age: { contains: "1" } };
		const both: RepositoryWhere<typeof Person> = {
			// @ts-expect-error: the text is a string
			name: { contains: 1 },
		};
		expect([where, number, both]).toHaveLength(3);
	});
});

describe("the option text", () => {
	test("takes text keys that are not sensitive (#660)", () => {
		for (const [options, expected] of [
			[{ text: "name" }, "a list of keys"],
			[{ text: ["nope"] }, "not a key"],
			[{ text: ["name", "name"] }, "twice"],
			[{ text: ["secret"] }, "sensitive"],
			[{ text: ["age"] }, "does not hold a text"],
			[{ text: ["born"] }, "does not hold a text"],
			[{ text: ["nick"] }, "option text does not have"],
			[{ indexes: { a: { where: [], startsWith: "city" } } }, "option text"],
			[
				{ indexes: { a: { where: [], startsWith: "name", orderBy: "age" } } },
				"startsWith: key",
			],
			[
				{
					indexes: {
						a: { where: [], startsWith: "name" },
						b: { where: [], startsWith: "name" },
					},
				},
				"are the same",
			],
		] as const) {
			let reason = "";
			try {
				peopleOf(options);
			} catch (error) {
				reason = (error as { details: { reason: string } }).details.reason;
			}
			expect(reason).toContain(expected);
		}
	});

	test("is what the provider gets, and describe() tells (#660)", async () => {
		const memory = inMemoryProvider();
		const given: (readonly string[] | undefined)[] = [];
		const People = peopleOf({
			provider: {
				...memory,
				count: async (context: RepositoryContext) => {
					given.push(context.text);
					return 0;
				},
			},
		});
		await People.count();
		expect(given).toEqual([["name", "nick", "email"]]);
		const { repositories } = applicationOf({
			name: "people",
			entities: { Person },
			repositories: { People },
		}).describe();
		expect(repositories.People?.text).toEqual(["name", "nick", "email"]);
		expect(repositories.People?.indexes.byName).toEqual({
			where: [],
			startsWith: "name",
		});
		const Plain = peopleOf({ text: undefined, indexes: {} });
		const plain = applicationOf({
			name: "p",
			entities: { Person },
			repositories: { Plain },
		});
		expect("text" in (plain.describe().repositories.Plain ?? {})).toBe(false);
	});
});

describe("the plan of a search", () => {
	const index = (name: string) => ({ access: "index", index: name }) as const;
	const scan = { access: "scan" } as const;

	test("an index serves the start of a text, and contains filters (#660)", async () => {
		const people = peopleOf();
		const name = { startsWith: "a" };
		for (const [query, plan] of [
			[{ where: { name } }, index("byName")],
			[{ where: { name, city: "x" } }, index("byCityName")],
			[{ where: { name }, orderBy: [{ key: "name" }] }, index("byName")],
			[{ where: { name }, orderBy: [{ key: "age" }] }, scan],
			[{ where: { name: { contains: "a" } } }, scan],
			[{ where: { name: { contains: "a" }, city: "x" } }, index("byCityName")],
			[{ where: { name: { startsWith: "a", exact: true } } }, scan],
			[
				{ where: { city: "x", nick: { startsWith: "a", exact: true } } },
				index("byCityNick"),
			],
			[{ where: { email: { startsWith: "a" } } }, scan],
			[{ where: {} }, scan],
			[{ orderBy: [{ key: "name" }] }, scan],
		] as const) {
			expect(await people.explain(query as never)).toEqual(plan);
		}
	});

	test("a store that filters no row by an operator reads one by its index alone (#660)", () => {
		const planned = { unique: ["id"], indexes, ranges: "indexed" as const };
		const planOf = (where: object, ranges?: "none") =>
			planQuery(
				{ ...planned, ...(ranges && { ranges }) },
				{ where: parseWhere(Person, where) },
			);
		const name = { startsWith: "a" };
		expect(planOf({ name, city: "x" })).toEqual(index("byCityName"));
		expect(planOf({ name, city: "x", nick: { startsWith: "b" } })).toEqual(
			scan,
		);
		expect(planOf({ name, age: { gt: 1 }, city: "x" })).toEqual(scan);
		expect(planOf({ name, city: "x" }, "none")).toEqual(scan);
	});
});

describe("a text in the steps of a use case", () => {
	const settings = {
		name: "CountPeople",
		blueprint: blueprintOf((ctx) => ({
			text: ctx.optional.string,
			age: ctx.optional.integer,
			any: ctx.optional.json,
		})),
		response: blueprintOf((ctx) => ({ count: ctx.integer })),
		strictSteps: true,
	} as const;

	test("a reference gives the text, and one that cannot be searched is invalid input (#660)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const People = peopleOf({ provider: spy });
		await add(People, "São Paulo", "são", "Rio");
		class CountPeople extends useCaseOf({
			...settings,
			dependencies: { people: People },
			steps: [
				{
					find: "people.count",
					args: [
						{
							where: {
								or: [
									{ name: { startsWith: "$input.text" } },
									{ name: { contains: "$input.text", exact: true } },
								],
							},
						},
					],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		}) {}
		const count = async (text?: string) =>
			(await CountPeople.run({ ...(text !== undefined && { text }) })).count;
		expect(await count("SAO")).toBe(2);
		expect(await count("o")).toBe(3);
		expect(await count()).toBe(0);
		spy.reset();
		for (const text of ["", "\u0301", "a".repeat(201), "a\u0000"])
			await expect(count(text)).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
		expect(spy.calls("Person")).toEqual([]);
	});

	test("an object of the input is never an operator, and the text is typed (#660)", async () => {
		const People = peopleOf();
		const steps = (given: string) =>
			[
				{
					find: "people.count",
					args: [{ where: { name: given } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			] as never;
		const Whole = useCaseOf({
			...settings,
			strictSteps: false,
			dependencies: { people: People },
			steps: steps("$input.any"),
		} as never) as unknown as { run(input: object): Promise<unknown> };
		await expect(Whole.run({ any: { contains: "a" } })).rejects.toMatchObject({
			name: "InvalidUseCaseInput",
		});
		useCaseOf({
			...settings,
			dependencies: { people: People },
			steps: [
				{
					find: "people.count",
					// @ts-expect-error: a number is no text to search for.
					args: [{ where: { name: { contains: 1 } } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		});
	});
});
