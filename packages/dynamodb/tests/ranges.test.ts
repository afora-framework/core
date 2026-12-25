import { afterAll, describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import type { ProviderQuery, RepositoryContext } from "@afora/core/adapters";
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

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.string,
		kind: ctx.string,
		title: ctx.optional.string,
		n: ctx.optional.number,
		at: ctx.optional.dateTime,
	})),
	{ name: "Entry", unique: ["slug"] },
) {}

const indexes = {
	byTitle: { where: ["kind"], orderBy: "title" },
	byN: { where: ["kind"], orderBy: "n" },
	byKind: { where: ["kind"] },
	allByN: { where: [], orderBy: "n" },
} as const;
const context = {
	entity: Entry,
	name: "Entries",
	unique: ["id", "slug"],
	indexes,
	env: {},
} as unknown as RepositoryContext;

/** More than the 1024 bytes a sort key holds. */
const LONG = "m".repeat(2000);
const TITLES = [
	"",
	"\u0000",
	"\u0001",
	"\u0001a",
	"\u0002",
	"\u0003",
	"a",
	"a\u0000",
	"a\u0001b",
	"ab",
	"m",
	"é",
	"\uffff",
	"\u{1F600}",
	"\u{10FFFF}z",
];
const NUMBERS = [-1e15, -10, -1.5, -1e-9, 0, 0.25, 9, 10, 1e15];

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

describe.each(stores.filter(({ here }) => here))(
	"ranges on $store",
	({ make }) => {
		test("the sort key keeps every range, in pages and either way (#659)", async () => {
			const provider = dynamoDbProvider(await make());
			const memory = inMemoryProvider();
			const rows = [
				...TITLES.map((title, i) => ({ title, id: `t${i}` })),
				...TITLES.map((title, i) => ({ title, id: `z${i}` })),
				...NUMBERS.map((n, i) => ({ n, id: `n${i}` })),
				{ id: "none" },
			].map((row) => ({
				kind: "k",
				slug: row.id,
				createdAt: "2027-01-01T00:00:00.000Z",
				...row,
			}));
			for (const row of rows) {
				await provider.insert(context, row);
				await memory.insert(context, row);
			}
			const check = async (query: ProviderQuery) => {
				const [found, expected] = await Promise.all(
					[provider, memory].map(async (from) => ({
						where: query.where,
						after: query.after,
						ids: (await from.findMany(context, query)).map(({ id }) => id),
					})),
				);
				expect(found).toEqual(expected as never);
			};
			for (const [index, key, bounds] of [
				["byTitle", "title", [...TITLES, LONG]],
				["byN", "n", [...NUMBERS, 3]],
			] as const) {
				for (const [at, bound] of bounds.entries()) {
					const other = bounds[(at + 3) % bounds.length];
					for (const range of [
						{ gt: bound },
						{ lte: bound },
						{ gte: bound, lt: other },
					]) {
						const where = { kind: "k", [key]: range };
						const base = { where, index };
						expect(await provider.count(context, base)).toBe(
							await memory.count(context, base),
						);
						await check({ ...base, orderBy: [{ key }, { key: "id" }] });
						for (const direction of ["asc", "desc"] as const) {
							const orderBy = [
								{ key, direction },
								{ key: "id", direction },
							];
							await check({ ...base, orderBy, limit: 2 });
							for (const from of [bound, other]) {
								const after = [from, "t5"];
								await check({ ...base, orderBy, limit: 3, after });
							}
						}
					}
				}
			}
		});

		test("a repository reads a range by the index ordered by its key, whatever others match (#659)", async () => {
			const Entries = repositoryOf({
				entity: Entry,
				provider: dynamoDbProvider(await make()),
				actions: ["create", "findMany", "count", "exists", "explain"],
				indexes: {
					byKindTitle: { where: ["kind", "title"] },
					byN: { where: ["kind"], orderBy: "n" },
				},
				scans: "reject",
			});
			for (const n of [1, 2, 3]) {
				await Entries.create({ slug: `s${n}`, kind: "k", title: "a", n });
			}
			const where = { kind: "k", title: "a", n: { gte: 2 } };
			expect(await Entries.explain({ where })).toEqual({
				access: "index",
				index: "byN",
			});
			expect(await Entries.count({ where })).toBe(2);
			expect(await Entries.exists({ where })).toBe(true);
			expect(await Entries.findMany({ where })).toHaveLength(2);
			// What the provider would refuse is a scan, refused before it.
			const both = { ...where, slug: { gt: "a" } };
			expect(await Entries.explain({ where: both })).toEqual({
				access: "scan",
			});
			await expect(Entries.count({ where: both })).rejects.toBeInstanceOf(
				InvalidRepositoryQuery,
			);
		});

		test("a repository reads by a range, of an order alone too (#659)", async () => {
			const Entries = repositoryOf({
				entity: Entry,
				provider: dynamoDbProvider(await make()),
				actions: ["create", "findMany", "findCursor", "count"],
				indexes,
				scans: "reject",
			});
			for (const n of [1, 2, 3]) {
				await Entries.create({ slug: `s${n}`, kind: `k${n}`, n });
			}
			const where = { n: { gte: 2 } };
			expect(
				(await Entries.findMany({ where, orderBy: [{ key: "n" }] })).map(
					({ n }) => n,
				),
			).toEqual([2, 3]);
			expect(await Entries.count({ where })).toBe(2);
			// Beside a unique key, a range of any key filters what was found.
			const slug = { in: ["s1", "s2"] };
			expect(await Entries.count({ where: { slug, kind: { gt: "k1" } } })).toBe(
				1,
			);
		});
	},
);

describe("what a range reads of DynamoDB", () => {
	const read = async (query: ProviderQuery) => {
		const { client, queries, commands } = recordingClient();
		await dynamoDbProvider({ table: "t", client }).findMany(context, query);
		return { inputs: queries().map(({ input }) => input), commands };
	};

	test("only the keys between its ends (#659)", async () => {
		const { inputs, commands } = await read({
			where: { kind: "k", n: { gte: 1, lt: 2 } },
			index: "byN",
			orderBy: [{ key: "n" }],
			limit: 10,
		});
		expect(commands).toHaveLength(1);
		expect(inputs[0]).toMatchObject({
			IndexName: "gsi2",
			KeyConditionExpression: "#pk = :pk AND #sk BETWEEN :first AND :last",
			ExpressionAttributeNames: { "#pk": "gsi2pk", "#sk": "gsi2sk" },
		});
	});

	test("nothing, when no value is between them or one is missing (#659)", async () => {
		for (const n of [{ gt: 2, lt: 1 }, { gte: undefined }]) {
			const { commands } = await read({
				where: { kind: "k", n },
				index: "byN",
			} as ProviderQuery);
			expect(commands).toEqual([]);
		}
	});

	test("nothing, for a range it cannot serve: it is refused (#659)", async () => {
		for (const legacyLayout of [
			undefined,
			{ entityPk: () => "OLD", markerSk: (value: unknown) => String(value) },
		]) {
			for (const query of [
				{ where: { n: { gt: 1 } } },
				{
					where: { kind: "k", at: { gt: "2027-01-01T00:00:00Z" } },
					index: "byKind",
				},
				{ where: { kind: "k", at: { gt: "2027-01-01T00:00:00Z" } } },
				{
					where: { kind: "k", n: { gt: 1 }, title: { gt: "a" } },
					index: "byN",
				},
			] as ProviderQuery[]) {
				const { client, commands } = recordingClient();
				const provider = dynamoDbProvider({
					table: "t",
					client,
					...(legacyLayout && { legacy: legacyLayout }),
				});
				for (const method of ["findMany", "findOne", "count"] as const) {
					await expect(provider[method](context, query)).rejects.toBeInstanceOf(
						InvalidRepositoryQuery,
					);
				}
				expect(commands).toEqual([]);
			}
		}
	});

	test("or and not filter what an index, an id or a unique key finds (#661)", async () => {
		const or = [{ title: "a" }, { n: { gt: 1 } }];
		for (const [query, reads] of [
			[{ where: { kind: "k", or }, index: "byKind" }, 1],
			[{ where: { kind: "k", title: { not: "a" } }, index: "byKind" }, 1],
			[{ where: { kind: "k", n: { gt: 1 }, or }, index: "byN" }, 1],
			[{ where: { id: "x", or, kind: { not: "k" } } }, 0],
		] as const) {
			const { inputs, commands } = await read(query);
			expect(commands).toHaveLength(1);
			expect(inputs).toHaveLength(reads);
			if (reads === 1) expect(inputs[0]?.IndexName).toBeDefined();
		}
	});

	test("nothing, for an or or a not it cannot serve, and for one no row meets (#661)", async () => {
		for (const where of [
			{ or: [{ kind: "k" }, { slug: "s" }] },
			{ or: [{ id: "x" }] },
			{ kind: { not: "k" } },
			{ id: { not: "x" } },
			{ title: "a", or: [{ kind: "k" }] },
		] as ProviderQuery["where"][]) {
			const { client, commands } = recordingClient();
			const provider = dynamoDbProvider({ table: "t", client });
			for (const method of ["findMany", "findOne", "count"] as const) {
				await expect(
					provider[method](context, { where }),
				).rejects.toBeInstanceOf(InvalidRepositoryQuery);
			}
			expect(commands).toEqual([]);
		}
		for (const where of [
			{ or: [] },
			{ or: [{ kind: undefined }, { n: { gt: null } }] },
			{ kind: { not: undefined } },
		] as ProviderQuery["where"][]) {
			expect((await read({ where })).commands).toEqual([]);
		}
	});

	test("without the GSIs, explain and the policy of scans say what is refused (#661)", async () => {
		const { client, commands } = recordingClient();
		const Entries = repositoryOf({
			entity: Entry,
			provider: dynamoDbProvider({ table: "t", client, indexes: false }),
			actions: ["findMany", "explain"],
			indexes,
			scans: "reject",
		});
		for (const where of [
			{ kind: "k", title: { not: "a" } },
			{ kind: "k", or: [{ title: "a" }, { n: 1 }] },
			{ kind: "k", n: { gt: 1 } },
		]) {
			expect(await Entries.explain({ where })).toEqual({ access: "scan" });
			await expect(Entries.findMany({ where })).rejects.toThrow(
				"matches no index",
			);
		}
		expect(commands).toEqual([]);
	});

	test("without the GSIs, a range is refused too (#659)", async () => {
		const { client, commands } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client, indexes: false });
		await expect(
			provider.findMany(context, {
				where: { kind: "k", n: { gt: 1 } },
				index: "byN",
			}),
		).rejects.toBeInstanceOf(InvalidRepositoryQuery);
		expect(commands.filter((one) => one instanceof QueryCommand)).toEqual([]);
	});
});
