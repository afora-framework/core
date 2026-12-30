import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { selectRows } from "@afora/core/adapters";
import { providerContract } from "@afora/core/testing";
import {
	DynamoDBDocumentClient,
	GetCommand,
	UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { recorded } from "../../../tests/support/record";
import * as encoding from "../src/encoding";
import { dynamoDbProvider } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	recordingClient,
} from "./support";

afterAll(dropTables);

// The encoding of the keys of a GSI: pure, nothing to reach.
const { sortValueOf, indexPartitionOf, indexSortKeyOf } =
	encoding as unknown as {
		sortValueOf: (value: unknown) => string;
		indexPartitionOf: (
			name: string,
			index: string,
			values: readonly unknown[],
		) => string;
		indexSortKeyOf: (order: unknown, id: string) => string;
	};

const ascending = (values: readonly unknown[]) => {
	const encoded = values.map((value) => sortValueOf(value));
	return [...encoded].sort() as unknown[];
};

describe("the order-preserving encoding of the sort key of a GSI", () => {
	test("numbers sort as numbers: negatives, fractions, zero and large ones (#260)", () => {
		const numbers = [
			-1e21, -10, -2, -1.5, -0.25, 0, 0.25, 1, 2, 9, 10, 100, 1e21,
		];
		expect(ascending(numbers)).toEqual(numbers.map((n) => sortValueOf(n)));
		expect(sortValueOf(9) < sortValueOf(10)).toBe(true);
		expect(sortValueOf(-10) < sortValueOf(-9)).toBe(true);
	});

	test("dates sort by time, as Date objects and as ISO 8601 strings (#260)", () => {
		const dates = [
			"1999-12-31T23:59:59.999Z",
			"2024-01-01T00:00:00.000Z",
			"2024-01-01T00:00:00.001Z",
			"2026-06-01T12:00:00.000Z",
		];
		expect(ascending(dates)).toEqual(dates.map((d) => sortValueOf(d)));
		expect(ascending(dates.map((d) => new Date(d)))).toEqual(
			dates.map((d) => sortValueOf(new Date(d))),
		);
		expect(sortValueOf(new Date(dates[1] as string))).toBe(
			sortValueOf(dates[1]),
		);
	});

	test("strings sort in order and booleans put false before true (#260)", () => {
		const strings = ["", "A", "Z", "a", "ab", "b", "é"];
		expect(ascending(strings)).toEqual(strings.map((s) => sortValueOf(s)));
		expect(sortValueOf(false) < sortValueOf(true)).toBe(true);
	});

	test("the encoding orders as selectRows does, compared byte by byte in UTF-8 as DynamoDB compares keys (#260)", () => {
		const values = [
			null,
			-Infinity,
			-1e300,
			-1,
			-Number.MIN_VALUE,
			0,
			Number.MIN_VALUE,
			1,
			Number.MAX_SAFE_INTEGER,
			Infinity,
			"",
			"\u0000",
			"\u0001",
			"\u0002",
			"\u0003",
			"a",
			"a\u0000",
			"a\u0001b",
			"a\u0002",
			"ab",
			"é",
			"\uffff",
			"😀",
			false,
			true,
		];
		const rows = values.map((v, n) => ({ id: String(n).padStart(2, "0"), v }));
		const expected = selectRows(rows, { orderBy: [{ key: "v" }] }).map(
			(row) => row.id,
		);
		const bytes = (text: string) => new TextEncoder().encode(text);
		const byBytes = (a: string, b: string) => {
			const [x, y] = [bytes(a), bytes(b)];
			for (let i = 0; i < Math.min(x.length, y.length); i++)
				if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
			return x.length - y.length;
		};
		const encoded = [...rows]
			.sort((a, b) =>
				byBytes(indexSortKeyOf(a.v, a.id), indexSortKeyOf(b.v, b.id)),
			)
			.map((row) => row.id);
		expect(encoded).toEqual(expected);
		// -0 is 0, as selectRows compares them.
		expect(sortValueOf(-0)).toBe(sortValueOf(0));
	});

	test("the sort key is the order value, then the id: ties break by id, never across values (#260)", () => {
		expect(indexSortKeyOf(1, "b") < indexSortKeyOf(1, "c")).toBe(true);
		expect(indexSortKeyOf(1, "z") < indexSortKeyOf(2, "a")).toBe(true);
		expect(indexSortKeyOf(9, "z") < indexSortKeyOf(10, "a")).toBe(true);
		// "a" then id "z" comes before "ab" then id "a", as the pairs compare.
		expect(indexSortKeyOf("a", "z") < indexSortKeyOf("ab", "a")).toBe(true);
		expect(indexSortKeyOf("a", "a") < indexSortKeyOf("a", "b")).toBe(true);
	});

	test("an index without an order has the id alone as its sort key (#260)", () => {
		expect(indexSortKeyOf(undefined, "abc")).toBe("abc");
	});

	test("the partition holds the repository, the index and the encoded values, and tells indexes and values apart (#260)", () => {
		const base = indexPartitionOf("GroupRepository", "byGroup", [1]);
		expect(base.startsWith("I#GroupRepository#byGroup#")).toBe(true);
		expect(base).not.toBe(
			indexPartitionOf("GroupRepository", "byGroup", ["1"]),
		);
		expect(base).not.toBe(indexPartitionOf("GroupRepository", "byName", [1]));
		expect(base).not.toBe(indexPartitionOf("OtherRepository", "byGroup", [1]));
		// Values do not run into one another.
		expect(indexPartitionOf("R", "i", ["a", "bc"])).not.toBe(
			indexPartitionOf("R", "i", ["ab", "c"]),
		);
		expect(indexPartitionOf("R", "i", [{ a: 1, b: 2 }])).toBe(
			indexPartitionOf("R", "i", [{ b: 2, a: 1 }]),
		);
	});
});

class Row extends entityOf(
	blueprintOf((ctx) => ({
		group: ctx.number,
		name: ctx.optionalOf(ctx.string),
		n: ctx.optionalOf(ctx.number),
	})),
	{ name: "Row" },
) {}

const INDEXES = {
	byGroup: { where: ["group"], orderBy: "n" },
	byName: { where: ["name"] },
} as const;

const contextOf = (indexes: object | undefined = INDEXES) =>
	({
		entity: Row,
		name: "RowRepository",
		unique: ["id"],
		env: {},
		...(indexes === undefined ? {} : { indexes }),
	}) as unknown as RepositoryContext;

const BY_GROUP_ORDER = [{ key: "n" as const }, { key: "id" as const }];

const entityItem = (data: Record<string, unknown>, extra = {}) => ({
	pk: "E#RowRepository",
	sk: data.id,
	data,
	m: "{}",
	...extra,
});

describe("declared indexes served from a GSI, through a client that records its requests", () => {
	test("the provider says it serves indexes, unless it is told the table has none (#260)", () => {
		const { client } = recordingClient();
		expect(dynamoDbProvider({ table: "t", client }).capabilities?.indexes).toBe(
			true,
		);
		expect(
			dynamoDbProvider({ table: "t", client, indexes: false } as never)
				.capabilities?.indexes,
		).not.toBe(true);
	});

	test("an insert sets the attribute pair of each index position, from the where values and the order value (#260)", async () => {
		const { client, puts } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.insert(contextOf(), {
			id: "r1",
			group: 1,
			name: "Ana",
			n: 3,
		});
		const item = puts().find((put) => put.pk === "E#RowRepository");
		expect(item).toMatchObject({
			gsi1pk: indexPartitionOf("RowRepository", "byGroup", [1]),
			gsi1sk: indexSortKeyOf(3, "r1"),
			gsi2pk: indexPartitionOf("RowRepository", "byName", ["Ana"]),
			gsi2sk: indexSortKeyOf(undefined, "r1"),
		});
	});

	test("a value that is missing leaves the item out of that index (#260)", async () => {
		const { client, puts } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.insert(contextOf(), { id: "r1", group: 1, n: 3 });
		const item = puts().find((put) => put.pk === "E#RowRepository");
		expect(item).toHaveProperty("gsi1pk");
		expect(item).not.toHaveProperty("gsi2pk");
		expect(item).not.toHaveProperty("gsi2sk");
		// A missing order value keeps the item in the index, first in its
		// order: the query of the index finds it, as the scan does.
		const second = recordingClient();
		await dynamoDbProvider({ table: "t", client: second.client }).insert(
			contextOf(),
			{ id: "r2", group: 1 },
		);
		const bare = second.puts().find((put) => put.pk === "E#RowRepository");
		expect(bare).toMatchObject({
			gsi1pk: indexPartitionOf("RowRepository", "byGroup", [1]),
			gsi1sk: indexSortKeyOf(null, "r2"),
		});
		expect(indexSortKeyOf(null, "r2") < indexSortKeyOf(-1e21, "a")).toBe(true);
	});

	test("changing an indexed value rewrites the attributes of the item, and clearing it drops them (#260)", async () => {
		const old = entityItem(
			{ id: "r1", group: 1, name: "Ana", n: 3 },
			{
				gsi1pk: indexPartitionOf("RowRepository", "byGroup", [1]),
				gsi1sk: indexSortKeyOf(3, "r1"),
				gsi2pk: indexPartitionOf("RowRepository", "byName", ["Ana"]),
				gsi2sk: "r1",
			},
		);
		const respond = (command: unknown) =>
			command instanceof GetCommand ? { Item: old } : {};
		const moved = recordingClient(respond);
		await dynamoDbProvider({ table: "t", client: moved.client }).update(
			contextOf(),
			{ id: "r1", group: 2, name: "Ana", n: 7 },
		);
		expect(
			moved.puts().find((put) => put.pk === "E#RowRepository"),
		).toMatchObject({
			gsi1pk: indexPartitionOf("RowRepository", "byGroup", [2]),
			gsi1sk: indexSortKeyOf(7, "r1"),
			gsi2pk: indexPartitionOf("RowRepository", "byName", ["Ana"]),
		});
		const cleared = recordingClient(respond);
		await dynamoDbProvider({ table: "t", client: cleared.client }).update(
			contextOf(),
			{ id: "r1", group: 1, n: 3 },
		);
		const item = cleared.puts().find((put) => put.pk === "E#RowRepository");
		expect(item).toHaveProperty("gsi1pk");
		expect(item).not.toHaveProperty("gsi2pk");
	});

	test("an update of an item written before the index was declared writes its attributes (#260)", async () => {
		const legacy = entityItem({ id: "r1", group: 1, name: "Ana", n: 3 });
		const { client, puts } = recordingClient((command) =>
			command instanceof GetCommand ? { Item: legacy } : {},
		);
		await dynamoDbProvider({ table: "t", client }).update(contextOf(), {
			id: "r1",
			group: 1,
			name: "Ana",
			n: 3,
		});
		expect(puts().find((put) => put.pk === "E#RowRepository")).toMatchObject({
			gsi1pk: indexPartitionOf("RowRepository", "byGroup", [1]),
		});
	});

	test("a read with query.index is one Query on the GSI, never a partition read (#260)", async () => {
		const rows = [
			entityItem({ id: "r1", group: 1, name: "Ana", n: 1 }),
			entityItem({ id: "r2", group: 1, name: "Bia", n: 2 }),
		];
		const { client, commands, queries } = recordingClient((command) =>
			(command as { constructor: { name: string } }).constructor.name ===
			"QueryCommand"
				? { Items: rows }
				: {},
		);
		const provider = dynamoDbProvider({ table: "t", client });
		const found = await provider.findMany(contextOf(), {
			index: "byGroup",
			where: { group: 1 },
			orderBy: BY_GROUP_ORDER,
			limit: 10,
		});
		expect(found.map((row) => row.id)).toEqual(["r1", "r2"]);
		expect(commands).toHaveLength(1);
		expect(queries()).toHaveLength(1);
		const [{ input }] = queries() as [{ input: Record<string, any> }];
		expect(input.IndexName).toBe("gsi1");
		expect(input.ScanIndexForward).toBe(true);
		expect(JSON.stringify(input.ExpressionAttributeValues)).toContain(
			indexPartitionOf("RowRepository", "byGroup", [1]),
		);
		// The second position is the second GSI.
		const second = recordingClient(() => ({ Items: [] }));
		await dynamoDbProvider({ table: "t", client: second.client }).findMany(
			contextOf(),
			{ index: "byName", where: { name: "Ana" } },
		);
		expect(second.queries().map((query) => query.input.IndexName)).toEqual([
			"gsi2",
		]);
	});

	test("count and findOne by an index are one Query on the GSI each (#260)", async () => {
		const rows = [entityItem({ id: "r1", group: 1, name: "Ana", n: 1 })];
		const { client, commands, queries } = recordingClient(() => ({
			Items: rows,
		}));
		const provider = dynamoDbProvider({ table: "t", client });
		const query = { index: "byGroup", where: { group: 1 } };
		expect(await provider.count(contextOf(), query)).toBe(1);
		expect((await provider.findOne(contextOf(), query))?.id).toBe("r1");
		expect(commands).toHaveLength(2);
		expect(queries().every((q) => q.input.IndexName === "gsi1")).toBe(true);
	});

	test("the direction of the order is ScanIndexForward, and other conditions are filtered within (#260)", async () => {
		const rows = [
			entityItem({ id: "r2", group: 1, name: "Bia", n: 2 }),
			entityItem({ id: "r1", group: 1, name: "Ana", n: 1 }),
		];
		const { client, queries } = recordingClient(() => ({ Items: rows }));
		const found = await dynamoDbProvider({ table: "t", client }).findMany(
			contextOf(),
			{
				index: "byGroup",
				where: { group: 1, name: "Ana" },
				orderBy: [{ key: "n", direction: "desc" }, { key: "id" }],
			},
		);
		expect(found.map((row) => row.id)).toEqual(["r1"]);
		expect(queries()).toHaveLength(1);
		expect(queries()[0]?.input.ScanIndexForward).toBe(false);
	});

	test("a cursor over an index pages with Limit and ExclusiveStartKey, not by reading the partition (#260)", async () => {
		const { client, queries, commands } = recordingClient(() => ({
			Items: [],
		}));
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.findMany(contextOf(), {
			index: "byGroup",
			where: { group: 1 },
			orderBy: BY_GROUP_ORDER,
			withDeleted: true,
			limit: 2,
			after: [3, "r3"],
		});
		expect(commands).toHaveLength(1);
		const [{ input }] = queries() as [{ input: Record<string, any> }];
		expect(input.IndexName).toBe("gsi1");
		expect(input.Limit).toBe(2);
		expect(input.ExclusiveStartKey).toEqual({
			pk: "E#RowRepository",
			sk: "r3",
			gsi1pk: indexPartitionOf("RowRepository", "byGroup", [1]),
			gsi1sk: indexSortKeyOf(3, "r3"),
		});
	});

	test("a table without GSIs (indexes: false) reads the partition as before and writes no GSI attributes (#260)", async () => {
		const { client, queries, puts } = recordingClient(() => ({ Items: [] }));
		const provider = dynamoDbProvider({
			table: "t",
			client,
			indexes: false,
		} as never);
		await provider.findMany(contextOf(), {
			index: "byGroup",
			where: { group: 1 },
		});
		expect(queries().length).toBeGreaterThan(0);
		for (const query of queries()) {
			expect(query.input.IndexName).toBeUndefined();
			expect(String(query.input.KeyConditionExpression)).toContain("pk = ");
		}
		await provider.insert(contextOf(), { id: "r1", group: 1, name: "A", n: 1 });
		const item = puts().find((put) => put.pk === "E#RowRepository");
		expect(
			Object.keys(item ?? {}).filter((key) => key.startsWith("gsi")),
		).toEqual([]);
	});

	test("a repository declaring more indexes than the table has GSIs fails on first use, by name (#260)", async () => {
		const { client, commands } = recordingClient();
		const provider = dynamoDbProvider({
			table: "t",
			client,
			indexes: ["only"],
		} as never);
		const error = await provider
			.insert(contextOf(), { id: "r1", group: 1 })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
		expect(String((error as Error).message)).toContain("RowRepository");
		expect(commands).toHaveLength(0);
		expect(() =>
			dynamoDbProvider({ table: "t", client, indexes: ["a", "a"] } as never),
		).toThrow(InvalidRepositoryDeclaration);
	});

	test("the GSIs can be named by the option, by position (#260)", async () => {
		const { client, queries } = recordingClient(() => ({ Items: [] }));
		const provider = dynamoDbProvider({
			table: "t",
			client,
			indexes: ["by_a", "by_b"],
		} as never);
		await provider.findMany(contextOf(), {
			index: "byName",
			where: { name: "Ana" },
		});
		expect(queries().map((query) => query.input.IndexName)).toEqual(["by_b"]);
	});
});

describe.skipIf(!endpoint)("declared indexes on DynamoDB Local", () => {
	providerContract(
		recorded("dynamodb", { describe, it: test, expect }),
		async () =>
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
		{ indexes: true, patchUniqueKeys: false },
	);

	test("an index read gives what the partition read gives, in the order of the index (#260)", async () => {
		const provider = dynamoDbProvider({
			table: await freshTable(),
			client: localClient,
		});
		const context = contextOf();
		const data = [
			{ id: "a", group: 1, name: "Ana", n: 5 },
			{ id: "b", group: 1, name: "Bia", n: -2 },
			{ id: "c", group: 2, name: "Ana", n: 1 },
			{ id: "d", group: 1, name: "Ana", n: 10 },
			{ id: "e", group: 1, name: "Ana", n: 5 },
		];
		for (const row of data) await provider.insert(context, row);
		const rows = await provider.findMany(context, {
			index: "byGroup",
			where: { group: 1 },
			orderBy: BY_GROUP_ORDER,
		});
		expect(rows.map((row) => row.id)).toEqual(["b", "a", "e", "d"]);
		const desc = await provider.findMany(context, {
			index: "byGroup",
			where: { group: 1 },
			orderBy: [{ key: "n", direction: "desc" }, { key: "id" }],
		});
		expect(desc.map((row) => row.id)).toEqual(["d", "a", "e", "b"]);
	});

	test("changing an indexed value moves the item between the partitions of the index (#260)", async () => {
		const table = await freshTable();
		const provider = dynamoDbProvider({ table, client: localClient });
		const context = contextOf();
		await provider.insert(context, { id: "a", group: 1, name: "Ana", n: 1 });
		await provider.update(context, { id: "a", group: 2, name: "Ana", n: 1 });
		const ids = async (group: number) =>
			(
				await provider.findMany(context, {
					index: "byGroup",
					where: { group },
				})
			).map((row) => row.id);
		expect(await ids(1)).toEqual([]);
		expect(await ids(2)).toEqual(["a"]);
		const stored = await DynamoDBDocumentClient.from(localClient).send(
			new GetCommand({
				TableName: table,
				Key: { pk: "E#RowRepository", sk: "a" },
			}),
		);
		expect(stored.Item?.gsi1pk).toBe(
			indexPartitionOf("RowRepository", "byGroup", [2]),
		);
		await provider.update(context, { id: "a", group: 2, n: 1 });
		expect(
			await provider.findMany(context, {
				index: "byName",
				where: { name: "Ana" },
			}),
		).toEqual([]);
	});

	test("reads by an index leave out soft-deleted and expired items, unless asked for them (#260)", async () => {
		const provider = dynamoDbProvider({
			table: await freshTable(),
			client: localClient,
		});
		const context = {
			...contextOf(),
			expiry: { key: "until" },
		} as unknown as RepositoryContext;
		const now = "2026-06-01T00:00:00.000Z";
		await provider.insert(context, { id: "a", group: 1, n: 1 });
		await provider.insert(context, {
			id: "b",
			group: 1,
			n: 2,
			until: "2026-01-01T00:00:00.000Z",
		});
		await provider.insert(context, {
			id: "c",
			group: 1,
			n: 3,
			deletedAt: "2026-01-01T00:00:00.000Z",
		});
		const ids = async (extra: object = {}) =>
			(
				await provider.findMany(context, {
					index: "byGroup",
					where: { group: 1 },
					orderBy: BY_GROUP_ORDER,
					limit: 10,
					now,
					...extra,
				})
			).map((row) => row.id);
		expect(await ids()).toEqual(["a"]);
		expect(await ids({ withExpired: true })).toEqual(["a", "b"]);
		expect(await ids({ withDeleted: true, withExpired: true })).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(
			await provider.count(context, {
				index: "byGroup",
				where: { group: 1 },
				now,
			}),
		).toBe(1);
	});

	test("an increment of an indexed value moves the item in the order of the index (#260)", async () => {
		const provider = dynamoDbProvider({
			table: await freshTable(),
			client: localClient,
		});
		const context = contextOf();
		await provider.insert(context, { id: "a", group: 1, n: 1 });
		await provider.insert(context, { id: "b", group: 1, n: 2 });
		await provider.increment?.(context, "a", { n: 5 });
		const rows = await provider.findMany(context, {
			index: "byGroup",
			where: { group: 1 },
			orderBy: BY_GROUP_ORDER,
			limit: 2,
		});
		expect(rows.map((row) => [row.id, row.n])).toEqual([
			["b", 2],
			["a", 6],
		]);
	});

	test("a cursor over an index walks every row once, page by page (#260)", async () => {
		const table = await freshTable();
		const provider = dynamoDbProvider({ table, client: localClient });
		const context = contextOf();
		for (let i = 0; i < 7; i++)
			await provider.insert(context, {
				id: `r${i}`,
				group: 1,
				name: "x",
				n: i % 3,
			});
		const stored = await DynamoDBDocumentClient.from(localClient).send(
			new GetCommand({
				TableName: table,
				Key: { pk: "E#RowRepository", sk: "r0" },
			}),
		);
		expect(stored.Item).toHaveProperty("gsi1pk");
		const seen: string[] = [];
		let after: unknown[] | undefined;
		for (;;) {
			const page = await provider.findMany(context, {
				index: "byGroup",
				where: { group: 1 },
				orderBy: BY_GROUP_ORDER,
				limit: 3,
				...(after === undefined ? {} : { after }),
			});
			seen.push(...page.map((row) => String(row.id)));
			if (page.length < 3) break;
			const last = page.at(-1) as Record<string, unknown>;
			after = [last.n, last.id];
		}
		expect(seen).toEqual(["r0", "r3", "r6", "r1", "r4", "r2", "r5"]);
	});

	test("app.migrate backfills the items written before the index was declared (#260)", async () => {
		const table = await freshTable();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({ topic: ctx.string, rank: ctx.number })),
			{ name: "Entry" },
		) {}
		const build = (provider: ReturnType<typeof dynamoDbProvider>) => {
			const Entries = repositoryOf({
				entity: Entry,
				actions: ["create", "findMany"],
				indexes: { byTopic: { where: ["topic"], orderBy: "rank" } },
				provider,
			});
			return applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider,
			});
		};
		// Written without the attributes: the index was not served yet.
		const before = build(
			dynamoDbProvider({ table, client: localClient, indexes: false } as never),
		);
		for (const rank of [2, 1, 3])
			await before.repositories.Entries.create(
				new Entry({ topic: "news", rank }),
			);
		const raw = (await localClient.send(
			new (
				await import("@aws-sdk/client-dynamodb")
			).ScanCommand({
				TableName: table,
			}),
		)) as { Items?: Record<string, unknown>[] };
		expect(JSON.stringify(raw.Items)).not.toContain("gsi1pk");

		const after = build(dynamoDbProvider({ table, client: localClient }));
		await after.migrate({ mode: "apply" });
		const scanned = (await localClient.send(
			new (
				await import("@aws-sdk/client-dynamodb")
			).ScanCommand({
				TableName: table,
			}),
		)) as { Items?: Record<string, unknown>[] };
		expect(
			scanned.Items?.filter((item) => "gsi1pk" in item && item.pk !== undefined)
				.length,
		).toBe(3);
		const rows = await after.repositories.Entries.findMany({
			where: { topic: "news" },
			orderBy: [{ key: "rank" }],
		});
		expect(rows.map((row) => row.rank)).toEqual([1, 2, 3]);
	});
});

describe("an increment whose index write fails after it was applied (#524)", () => {
	const named = (name: string) =>
		Object.assign(new Error(name), { name }) as Error;
	const isUpdate = (command: unknown) => command instanceof UpdateCommand;
	const isIncrement = (command: unknown) =>
		isUpdate(command) &&
		String(
			(command as { input: { UpdateExpression: string } }).input
				.UpdateExpression,
		).includes("#data.#d0");
	const stored = (n: number) =>
		entityItem({ id: "a", group: 1, n, name: "Ana" });

	/** Counts the requests; `onIndex` answers each write of the index keys. */
	function rig(onIndex: (call: number) => unknown) {
		const warnings: unknown[][] = [];
		let increments = 0;
		let indexWrites = 0;
		let reads = 0;
		const { client } = recordingClient((command) => {
			if (isIncrement(command)) {
				increments += 1;
				return { Attributes: stored(6) };
			}
			if (isUpdate(command)) {
				indexWrites += 1;
				return onIndex(indexWrites);
			}
			if (command instanceof GetCommand) {
				reads += 1;
				return { Item: stored(6) };
			}
			return {};
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			retry: { attempts: 3, baseDelayMs: 0 },
			logger: {
				debug: () => {},
				warn: (...args: unknown[]) => warnings.push(args),
			},
		});
		return {
			provider,
			warnings,
			counts: () => ({ increments, indexWrites, reads }),
		};
	}

	test("a conflict on the index write repeats that write only, from a fresh read (#524)", async () => {
		const { provider, counts, warnings } = rig((call) => {
			if (call === 1) throw named("TransactionConflictException");
			return {};
		});
		const data = await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(data).toMatchObject({ id: "a", n: 6 });
		expect(counts()).toEqual({ increments: 1, indexWrites: 2, reads: 1 });
		expect(warnings).toEqual([]);
	});

	test("a conflict on the increment itself repeats the increment (#524)", async () => {
		let first = true;
		const { client, commands } = recordingClient((command) => {
			if (isIncrement(command)) {
				if (first) {
					first = false;
					throw named("TransactionConflictException");
				}
				return { Attributes: stored(6) };
			}
			return {};
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			retry: { attempts: 3, baseDelayMs: 0 },
		});
		await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(commands.filter(isIncrement)).toHaveLength(2);
	});

	test("an index write that keeps conflicting resolves with the incremented value and warns, without a second increment (#524)", async () => {
		const { provider, counts, warnings } = rig(() => {
			throw named("TransactionConflictException");
		});
		const data = await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(data).toMatchObject({ id: "a", n: 6 });
		expect(counts().increments).toBe(1);
		expect(counts().indexWrites).toBe(3);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.[0]).toBe("dynamodb.indexes");
		expect(JSON.stringify(warnings[0])).toContain("app.migrate");
	});

	test("a failure that is not a conflict resolves with the incremented value, warns and is not repeated (#524)", async () => {
		const { provider, counts, warnings } = rig(() => {
			throw named("ProvisionedThroughputExceededException");
		});
		const data = await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(data).toMatchObject({ id: "a", n: 6 });
		expect(counts()).toEqual({ increments: 1, indexWrites: 1, reads: 0 });
		expect(warnings).toHaveLength(1);
	});

	test("a row that is gone between the two requests has no index left to repair (#524)", async () => {
		const warnings: unknown[] = [];
		let indexWrites = 0;
		const { client } = recordingClient((command) => {
			if (isIncrement(command)) return { Attributes: stored(6) };
			if (isUpdate(command)) {
				indexWrites += 1;
				throw named("TransactionConflictException");
			}
			return {};
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			retry: { attempts: 3, baseDelayMs: 0 },
			logger: { debug: () => {}, warn: (...args) => warnings.push(args) },
		});
		const data = await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(data).toMatchObject({ n: 6 });
		expect(indexWrites).toBe(1);
		expect(warnings).toEqual([]);
	});

	test("an expired row still holds stale keys: the index write is repeated, by the date of the call, not the clock (#524)", async () => {
		let indexWrites = 0;
		const row = entityItem({
			id: "a",
			group: 1,
			n: 6,
			until: "2025-06-01T00:00:00.000Z",
		});
		const { client } = recordingClient((command) => {
			if (isIncrement(command)) return { Attributes: row };
			if (isUpdate(command)) {
				indexWrites += 1;
				if (indexWrites === 1) throw named("TransactionConflictException");
				return {};
			}
			if (command instanceof GetCommand) return { Item: row };
			return {};
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			retry: { attempts: 3, baseDelayMs: 0 },
		});
		const context = {
			...contextOf(),
			expiry: { key: "until" },
		} as unknown as RepositoryContext;
		await provider.increment?.(
			context,
			"a",
			{ n: 5 },
			{
				now: "2025-01-01T00:00:00.000Z",
			},
		);
		expect(indexWrites).toBe(2);
	});

	test("a logger that throws does not make an applied increment reject (#524)", async () => {
		const { client } = recordingClient((command) => {
			if (isIncrement(command)) return { Attributes: stored(6) };
			if (isUpdate(command))
				throw named("ProvisionedThroughputExceededException");
			return {};
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			logger: {
				debug: () => {},
				warn: () => {
					throw new Error("logger down");
				},
			},
		});
		const data = await provider.increment?.(contextOf(), "a", { n: 5 });
		expect(data).toMatchObject({ n: 6 });
	});
});
