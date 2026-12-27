import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";
import { spyProvider } from "../../testing";

class City extends entityOf(
	blueprintOf((ctx) => ({
		org: ctx.string,
		name: ctx.string,
		nick: ctx.optional.string,
		size: ctx.optional.integer,
		q: ctx.optional.string,
		secret: ctx.optional.string,
	})),
	{ sensitive: ["secret"], plugins: (ctx) => [ctx.ownable] },
) {}

const ana = "0190a6a0-0000-7000-8000-00000000000a";
const bob = "0190a6a0-0000-7000-8000-00000000000b";

const citiesOf = (provider = inMemoryProvider(), options: object = {}) =>
	repositoryOf({
		entity: City,
		provider,
		actions: ["findPage", "create"],
		text: ["name", "nick", "org", "q"],
		...options,
	});

async function atlasOf(provider = inMemoryProvider()) {
	const Cities = citiesOf(provider);
	for (const [org, name, nick, ownerId] of [
		["o1", "São Paulo", "Sampa", ana],
		["o1", "Santos", undefined, ana],
		["o2", "São Luís", undefined, bob],
		["o2", "100%_real", "são", bob],
	] as const)
		await Cities.create({ org, name, nick, ownerId });
	const orderBy = [{ key: "createdAt" }, { key: "name" }] as const;
	return {
		Cities,
		Atlas: commandOf({
			name: "Atlas",
			useCases: (ctx) => ({
				one: ctx.list(Cities, { search: ["name"], orderBy }),
				all: ctx.list(Cities, {
					name: "All",
					search: ["name", "nick"],
					orderBy,
				}),
				mine: ctx.list(Cities, {
					name: "Mine",
					owner: { context: "userId" },
					where: ["org"],
					filter: ["name", { key: "size", range: true }],
					search: ["name"],
					orderBy,
				}),
				ours: ctx.list(Cities, {
					name: "Ours",
					owner: { context: "userId" },
					search: ["name", "nick"],
					orderBy,
				}),
			}),
		}),
	};
}

describe("list with search", () => {
	test("q finds a text in any of the keys, and a blank one asks nothing (#660)", async () => {
		const { Atlas } = await atlasOf();
		const names = async (operation: "one" | "all", q?: string) => {
			const page = await Atlas.run(operation, q === undefined ? {} : { q });
			expect(page.total).toBe(page.items.length);
			return page.items.map(({ name }) => name).sort();
		};
		const all = ["100%_real", "Santos", "São Luís", "São Paulo"];
		for (const blank of [undefined, "", "   ", "\t"])
			expect(await names("all", blank)).toEqual(all);
		expect(await names("one", "SAO")).toEqual(["São Luís", "São Paulo"]);
		expect(await names("all", " sao ")).toEqual([
			"100%_real",
			"São Luís",
			"São Paulo",
		]);
		expect(await names("one", "%")).toEqual(["100%_real"]);
		expect(await names("all", "samp")).toEqual(["São Paulo"]);
	});

	test("it stays with the owner, where and the filters (#660)", async () => {
		const { Atlas } = await atlasOf();
		const names = async (
			operation: "mine" | "ours",
			input: object,
			userId: string,
		) =>
			(
				await Atlas.run(operation, input as never, { context: { userId } })
			).items
				.map(({ name }) => name)
				.sort();
		expect(await names("ours", { q: "s" }, ana)).toEqual([
			"Santos",
			"São Paulo",
		]);
		expect(await names("ours", { q: "sao" }, bob)).toEqual([
			"100%_real",
			"São Luís",
		]);
		expect(await names("mine", { org: "o2", q: "sao" }, ana)).toEqual([]);
		// The filter of a key that is searched holds beside the search.
		expect(
			await names("mine", { org: "o1", q: "sant", name: "São Paulo" }, ana),
		).toEqual([]);
		expect(
			await names("mine", { org: "o1", q: "paulo", name: "São Paulo" }, ana),
		).toEqual(["São Paulo"]);
	});

	test("it never leaves the tenant (#660)", async () => {
		const provider = inMemoryProvider();
		const { Cities } = await atlasOf(provider);
		const Scoped = citiesOf(provider, {
			scope: { key: "org", context: "org" },
			text: ["name", "nick"],
		});
		expect(Cities).toBeDefined();
		const Tenant = commandOf({
			name: "Tenant",
			useCases: (ctx) => ({
				all: ctx.list(Scoped, { search: ["name", "nick"] }),
			}),
		});
		const run = Tenant.run as unknown as (
			...args: unknown[]
		) => Promise<{ items: { org: string }[]; total: number }>;
		const page = await run("all", { q: "sao" }, { context: { org: "o2" } });
		expect(page.total).toBe(2);
		expect(page.items.map(({ org }) => org)).toEqual(["o2", "o2"]);
	});

	test("a text that cannot be searched is refused before a read (#660)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const { Atlas } = await atlasOf(spy);
		spy.reset();
		for (const q of [
			"a".repeat(201),
			"\u{1F600}".repeat(150),
			"\u0301",
			"a\u0000",
			"\ud800",
			{ contains: "a" },
			["a"],
			1,
		]) {
			await expect(Atlas.run("all", { q } as never)).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
		}
		await expect(
			Atlas.run("all", { "name.contains": "a" } as never),
		).rejects.toThrow();
		expect(spy.calls("City")).toEqual([]);
	});

	test("the input is typed, and describe() gives the option (#660)", async () => {
		const { Atlas, Cities } = await atlasOf();
		type Input = Parameters<typeof Atlas.run<"all">>[1];
		expectTypeOf<{ q: string }>().toExtend<Input>();
		expectTypeOf<keyof Input & string>().toEqualTypeOf<
			"limit" | "offset" | "q"
		>();
		const App = applicationOf({
			name: "atlas",
			entities: { City },
			repositories: { Cities },
			commands: { Atlas },
		});
		expect(App.describe().useCases.All?.generic?.options).toMatchObject({
			search: ["name", "nick"],
		});
	});

	test("refuses, at declaration, what it cannot search (#660)", () => {
		const reason = (
			options: object,
			repository: object = citiesOf(),
		): string => {
			try {
				StdUseCases.context.list(repository as never, options as never);
				return "";
			} catch (error) {
				return String((error as Error).message) + JSON.stringify(error);
			}
		};
		const owner = { context: "userId" };
		class Odd extends entityOf(
			blueprintOf((ctx) => ({ or: ctx.string, name: ctx.string })),
		) {}
		const Odds = repositoryOf({
			entity: Odd,
			actions: ["findPage"],
			text: ["name", "or"],
		});
		for (const [options, expected, repository] of [
			[{ search: "name" }, "list of keys"],
			[{ search: [] }, "list of keys"],
			[{ search: [{ key: "name" }] }, "list of keys"],
			[{ search: ["nope"] }, "nope"],
			[{ search: ["name", "name"] }, "twice"],
			[{ search: ["secret"] }, "sensitive"],
			[{ search: ["size"] }, "option text"],
			[{ search: ["ownerId"], owner }, "owner key"],
			[{ search: ["name"], where: ["name"] }, "in where"],
			[{ search: ["name"], filter: ["q"] }, "input of search"],
			[{ search: ["name", "or"] }, 'named \\"or\\"', Odds],
			[{ search: ["name"], filter: ["name"] }, 'named \\"or\\"', Odds],
			[
				{ search: ["org"] },
				"key of the scope",
				citiesOf(undefined, {
					scope: { key: "org", context: "org" },
					text: ["name"],
				}),
			],
		] as const) {
			expect(reason(options, repository)).toContain(
				expected.replace(/\\/g, ""),
			);
		}
		expect(reason({ search: ["name"] }, Odds)).toBe("");
		// A provider that says it does not search inside a text is told at once;
		// one that says nothing yet is asked when the use case runs.
		const { capabilities, ...rest } = inMemoryProvider();
		const over = (given: object) =>
			reason({ search: ["name"] }, citiesOf(given as never));
		for (const operators of [undefined, ["startsWith"]])
			expect(
				over({ ...rest, capabilities: { ...capabilities, operators } }),
			).toContain("does not search inside a text");
		expect(over({ ...rest, capabilities: undefined })).toBe("");
	});
});
