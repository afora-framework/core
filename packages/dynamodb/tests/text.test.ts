import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryQuery,
	repositoryOf,
} from "@afora/core";
import { foldText, type RepositoryContext } from "@afora/core/adapters";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { dynamoDbProvider } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	miniDynamo,
	recordingClient,
} from "./support";

afterAll(dropTables);

class Person extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.string,
		city: ctx.string,
		name: ctx.optional.string,
		points: ctx.optional.integer,
	})),
	{ name: "Person", unique: ["slug"], change: ["name", "city", "points"] },
) {}

const indexes = {
	byName: { where: ["city"], startsWith: "name" },
	allByName: { where: [], startsWith: "name" },
	byCity: { where: ["city"] },
	ordered: { where: ["city"], orderBy: "name" },
} as const;
const text = ["name"] as const;
const actions = [
	"create",
	"update",
	"patch",
	"increment",
	"delete",
	"restore",
	"findMany",
	"findCursor",
	"findById",
	"count",
] as const;

const stores = [
	{
		store: "a DynamoDB in memory",
		here: true,
		make: async () => ({ client: miniDynamo().client, table: "t" }),
	},
	{
		store: "DynamoDB Local",
		here: endpoint !== undefined,
		make: async () => ({
			client: DynamoDBDocumentClient.from(localClient, {
				marshallOptions: { removeUndefinedValues: true },
			}),
			table: await freshTable(),
		}),
	},
];
type Options = Parameters<typeof dynamoDbProvider>[0];

/** A repository over `options`, by itself and in an application that migrates it. */
const over = (options: Options, declared: object = { text, indexes }) => {
	const People = repositoryOf({
		entity: Person,
		provider: dynamoDbProvider(options),
		deletion: "soft",
		actions,
		...declared,
	});
	return {
		People,
		app: applicationOf({
			name: "people",
			entities: { Person },
			repositories: { People },
		}),
	};
};

const reasonOf = async (work: Promise<unknown>): Promise<string> => {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return (error as { details: { reason: string } }).details.reason;
};

describe.each(stores.filter(({ here }) => here))(
	"startsWith on $store",
	({ make }) => {
		test("finds what foldText says, whatever the text holds (#660)", async () => {
			const { People } = over(await make());
			const long = "É".repeat(300);
			const names = [
				...["São Paulo", "sa\u0303o", "SAO", "saz", "sb", "Straße", "İzmir"],
				...[
					"が",
					"か",
					"한",
					"하",
					"%",
					"_",
					"a\u0000b",
					"a\u0001",
					"a\u0002c",
				],
				...["\u{1F600}", "\u{10ffff}", "\u{10ffff}z", "\ud7ff", "\ue000", ""],
				...[long, `${long}a`],
			];
			for (const [at, name] of names.entries())
				await People.create({ slug: `s${at}`, city: "x", name });
			await People.create({ slug: "none", city: "x" });
			await People.create({ slug: "far", city: "y", name: "São" });
			for (const search of [...names, "é".repeat(200), "s", "a"]) {
				if (foldText(search) === "" || search.includes("\u0000")) continue;
				if (search.length > 200) continue;
				const where = { city: "x", name: { startsWith: search } };
				const found = await People.findMany({ where });
				expect([search, found.map(({ name }) => name).sort()]).toEqual([
					search,
					names
						.filter((name) => foldText(name).startsWith(foldText(search)))
						.sort(),
				]);
				const exact = { city: "x", name: { startsWith: search, exact: true } };
				expect(
					(await People.findMany({ where: exact }))
						.map(({ name }) => name)
						.sort(),
				).toEqual(names.filter((name) => name.startsWith(search)).sort());
			}
			expect(
				await People.count({ where: { name: { startsWith: "SAO" } } }),
			).toBe(4);
		});

		test("orders and pages what it finds, and keeps to its city (#660)", async () => {
			const { People } = over(await make());
			for (let at = 0; at < 9; at += 1)
				await People.create({
					slug: `s${at}`,
					city: at % 3 ? "x" : "y",
					name: `São ${9 - at}`,
				});
			const where = { city: "x", name: { startsWith: "sao" } } as const;
			const expected = ["São 1", "São 2", "São 4", "São 5", "São 7", "São 8"];
			const orderBy = [{ key: "name" }] as never;
			expect(
				(await People.findMany({ where, orderBy, limit: 2, offset: 1 })).map(
					({ name }) => name,
				),
			).toEqual(expected.slice(1, 3));
			const seen: unknown[] = [];
			let after: string | undefined;
			do {
				const page = await People.findCursor({
					where,
					orderBy,
					limit: 4,
					...(after === undefined ? {} : { after }),
				} as never);
				seen.push(...page.items.map(({ name }) => name));
				after = page.next;
			} while (after !== undefined && seen.length < 20);
			expect(seen).toEqual(expected);
		});

		test("every write moves it: update, patch, delete, restore (#660)", async () => {
			const { People } = over(await make());
			const { id } = await People.create({ slug: "a", city: "x", name: "Ána" });
			const found = async (start: string) =>
				People.count({ where: { city: "x", name: { startsWith: start } } });
			expect(await found("ANA")).toBe(1);
			const held = (await People.findById(id)) as Person;
			held.change.name("Béa");
			await People.update(held);
			expect([await found("ana"), await found("bea")]).toEqual([0, 1]);
			await People.patch(id, { name: "Çira" });
			expect([await found("bea"), await found("cir")]).toEqual([0, 1]);
			await People.increment(id, { points: 1 });
			expect(await found("cir")).toBe(1);
			await People.delete(id);
			expect(await found("cir")).toBe(0);
			await People.restore(id);
			expect(await found("cir")).toBe(1);
			expect(JSON.stringify(await People.findById(id))).not.toContain("cira");
		});

		test("items stored before the index are refused, then filled (#660)", async () => {
			const options = await make();
			const old = over(options, {});
			await old.People.create({ slug: "a", city: "x", name: "São" });
			const { People, app } = over(options);
			const where = { city: "x", name: { startsWith: "sao" } } as const;
			await People.create({ slug: "b", city: "x", name: "SÃO" });
			for (let time = 0; time < 2; time += 1)
				expect(await reasonOf(People.findMany({ where }))).toContain(
					"app.migrate",
				);
			await app.migrate({ mode: "apply" });
			expect(await People.count({ where })).toBe(2);
			expect(await over(options).People.count({ where })).toBe(2);
		});
	},
);

describe("what DynamoDB refuses of a text", () => {
	test("contains, and a start no index finds, before a request (#660)", async () => {
		const { client, commands: sent } = recordingClient();
		const { People } = over({ client, table: "t" });
		const provider = dynamoDbProvider({ client, table: "t" });
		expect(provider.capabilities.operators).toContain("startsWith");
		expect(provider.capabilities.operators).not.toContain("contains");
		const context = {
			entity: Person,
			name: "People",
			unique: ["id", "slug"],
			indexes: { byName: indexes.byName },
			text,
			env: {},
		} as unknown as RepositoryContext;
		for (const where of [
			{ city: "x", name: { contains: "a" } },
			{ id: "a", name: { contains: "a" } },
			{ city: "x", or: [{ name: { contains: "a", exact: true } }] },
			{ name: { startsWith: "a" } },
			{ city: { in: ["x", "y"] }, name: { startsWith: "a" } },
			{ city: "x", name: { startsWith: "a" }, points: { gt: 1 } },
			{ city: "x", name: { startsWith: "a", exact: true } },
		]) {
			const query = { where, index: "byName" } as never;
			await reasonOf(provider.findMany(context, query));
			await reasonOf(provider.count(context, query));
		}
		await expect(
			People.findMany({ where: { name: { contains: "a" } } }),
		).rejects.toThrow();
		expect(sent).toHaveLength(0);
	});

	test("a table with no item yet is looked at once (#660)", async () => {
		const { client } = miniDynamo();
		const { client: counting, commands: sent } = recordingClient((command) =>
			client.send(command as never),
		);
		const { People } = over({ client: counting, table: "t" });
		const where = { city: "x", name: { startsWith: "a" } } as const;
		await People.count({ where });
		const before = sent.length;
		await People.count({ where });
		expect(sent.slice(before)).toHaveLength(1);
		expect(sent.at(-1)).toBeInstanceOf(QueryCommand);
	});
});
