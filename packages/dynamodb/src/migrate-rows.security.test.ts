import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
	wrapProvider,
} from "@afora/core";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "@afora/core/adapters";
import {
	CreateTableCommand,
	DeleteTableCommand,
	DynamoDBClient,
	UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "./index";

/** Runs against DynamoDB Local, when DYNAMODB_ENDPOINT is set. */
const endpoint = process.env.DYNAMODB_ENDPOINT;
const client = new DynamoDBClient({
	endpoint: endpoint ?? "http://localhost:8000",
	region: process.env.AWS_REGION ?? "local",
	credentials: { accessKeyId: "local", secretAccessKey: "local" },
});
const TableName = `afora-rows-${Date.now()}-${process.pid}`;
afterAll(async () => {
	if (endpoint) await client.send(new DeleteTableCommand({ TableName }));
	client.destroy();
});

class Wallet extends entityOf(
	blueprintOf((ctx) => ({
		balance: ctx.integer.with({ renamedFrom: "amount" }),
		owner: ctx.string,
		label: ctx.string,
		tags: ctx.json,
	})),
	{
		name: "Wallet",
		schemaVersion: 2,
		unique: ["owner"],
		upgrade: {
			// Reads another key than the one it gives.
			2: (data) => ({ ...data, label: `${data.owner}: ${data.amount}` }),
		},
	},
) {}

const ids = [1, 2, 3, 4, 5].map(
	(last) => `0190a1b2-c3d4-7e5f-8a9b-00000000000${last}`,
);
const [a, b, c, d, e] = ids as [string, string, string, string, string];
const createdAt = "2026-01-01T00:00:00.000Z";
const deletedAt = "2026-01-02T00:00:00.000Z";

describe.skipIf(!endpoint)(
	"SEC-105: a rewrite keeps what was written after its page was read",
	() => {
		beforeAll(async () => {
			await client.send(
				new CreateTableCommand({
					TableName,
					BillingMode: "PAY_PER_REQUEST",
					AttributeDefinitions: [
						{ AttributeName: "pk", AttributeType: "S" },
						{ AttributeName: "sk", AttributeType: "S" },
					],
					KeySchema: [
						{ AttributeName: "pk", KeyType: "HASH" },
						{ AttributeName: "sk", KeyType: "RANGE" },
					],
				}),
			);
		});

		test("reads the row again, brings it up and writes it", async () => {
			const provider = dynamoDbProvider({
				table: TableName,
				client,
				indexes: false,
			});
			const calls: string[] = [];
			let ran = false;
			/** What other calls write once the page was read. */
			const between = async (raw: RepositoryContext) => {
				const read = async (id: string) =>
					(await provider.findOne(raw, { where: { id } })) as RepositoryData;
				await provider.increment?.(raw, a, { amount: 50 });
				await provider.update(raw, { ...(await read(b)), owner: "bia" });
				await provider.update(raw, { ...(await read(c)), deletedAt });
				await provider.remove(raw, d);
			};
			const watched: IRepositoryProvider = wrapProvider(
				provider as IRepositoryProvider,
				{
					async around({ operation, context }, next) {
						calls.push(operation);
						const result = await next();
						if (operation === "findMany" && !ran) {
							ran = true;
							await between(context as RepositoryContext);
						}
						return result;
					},
				},
			);
			const Wallets = repositoryOf({ entity: Wallet, actions: ["findMany"] });
			const app = applicationOf({
				name: "bank",
				entities: { Wallet },
				repositories: { Wallets },
				provider: watched,
			});
			const raw = {
				entity: Wallet,
				name: "WalletRepository",
				unique: ["id", "owner"],
				indexes: {},
				env: {},
			} as unknown as RepositoryContext;
			const tags = { list: [1, { deep: null }], ratio: 0.1 };
			for (const id of ids)
				await provider.insert(raw, {
					id,
					createdAt,
					amount: 100,
					owner: `o${id.at(-1)}`,
					tags,
				});

			const report = await app.migrate({ mode: "apply" });
			expect(report.entities.Wallet).toMatchObject({
				scanned: 4,
				upgraded: 4,
				invalid: [],
			});
			const rows = await provider.findMany(raw, {
				withDeleted: true,
				orderBy: [{ key: "id", direction: "asc" }],
			});
			const row = { createdAt, tags, balance: 100, $v: 2 };
			expect(rows).toEqual([
				{ ...row, id: a, balance: 150, owner: "o1", label: "o1: 150" },
				{ ...row, id: b, owner: "bia", label: "bia: 100" },
				{ ...row, id: c, owner: "o3", deletedAt, label: "o3: 100" },
				{ ...row, id: e, owner: "o5", label: "o5: 100" },
			]);

			// Rows in the current shape take no other query.
			calls.length = 0;
			await app.migrate({ mode: "apply" });
			expect(calls).toEqual(["migrate", "findMany"]);
		});

		for (const attempts of [1, 10])
			test(`a number with more digits than JavaScript reads is compared as stored, with ${attempts} attempts`, async () => {
				class Meter extends entityOf(
					blueprintOf((ctx) => ({
						total: ctx.number,
						label: ctx.string.with({ fill: "none" }),
					})),
					{ name: `Meter${attempts}` },
				) {}
				const provider = dynamoDbProvider({
					table: TableName,
					client,
					indexes: false,
					retry: { attempts },
				});
				const raw = {
					entity: Meter,
					name: `Meter${attempts}Repository`,
					unique: ["id"],
					indexes: {},
					env: {},
				} as unknown as RepositoryContext;
				for (const id of [a, b]) {
					await provider.insert(raw, { id, createdAt, total: 100000.1 });
					// Added in decimal: 100000.4333333333333333.
					await provider.increment?.(raw, id, { total: 1 / 3 });
				}
				let ran = false;
				const app = applicationOf({
					name: "energy",
					entities: { [`Meter${attempts}`]: Meter },
					repositories: {
						Meters: repositoryOf({ entity: Meter, actions: ["findMany"] }),
					},
					provider: wrapProvider(provider as IRepositoryProvider, {
						async around({ operation }, next) {
							const result = await next();
							if (operation === "findMany" && !ran) {
								ran = true;
								await provider.increment?.(raw, b, { total: 1 });
							}
							return result;
						},
					}),
				});
				await app.migrate({ mode: "apply" });
				const rows = await provider.findMany(raw, {
					orderBy: [{ key: "id", direction: "asc" }],
				});
				expect(rows).toMatchObject([{ label: "none" }, { label: "none" }]);
				expect(rows[0]?.total).toBeCloseTo(100000.43333333333, 9);
				expect(rows[1]?.total).toBeCloseTo(100001.43333333333, 9);
			});

		test("sets and bytes are compared by what they hold, beside such a number", async () => {
			const provider = dynamoDbProvider({
				table: TableName,
				client,
				indexes: false,
			});
			const raw = {
				entity: Wallet,
				name: "SetRepository",
				unique: ["id"],
				indexes: {},
				env: {},
			} as unknown as RepositoryContext;
			const row = {
				id: a,
				createdAt,
				total: 100000.43333333333,
				tags: new Set(["x", "y"]),
				raw: new Uint8Array([1, 2]),
			};
			await provider.insert(raw, row);
			// The provider writes none, but reads those of another writer.
			await client.send(
				new UpdateItemCommand({
					TableName,
					Key: { pk: { S: "E#SetRepository" }, sk: { S: a } },
					UpdateExpression:
						"SET #data.tags = :tags, #data.#raw = :raw, #data.#total = :total",
					ExpressionAttributeNames: {
						"#data": "data",
						"#raw": "raw",
						"#total": "total",
					},
					ExpressionAttributeValues: {
						":tags": { SS: ["y", "z"] },
						":raw": { B: new Uint8Array([1, 2]) },
						":total": { N: "100000.4333333333333333" },
					},
				}),
			);
			const update = (expected: RepositoryData) =>
				provider.update(raw, { ...row, owner: "ana" }, {
					[Symbol.for("afora.repository.expectedRow")]: expected,
				} as object);
			await expect(update(row)).rejects.toBeInstanceOf(
				RepositoryConcurrencyConflict,
			);
			await expect(
				update({
					...row,
					tags: new Set(["z", "y"]),
					raw: new Uint8Array([1, 3]),
				}),
			).rejects.toBeInstanceOf(RepositoryConcurrencyConflict);
			await update({ ...row, tags: new Set(["z", "y"]) });
			expect(await provider.findOne(raw, { where: { id: a } })).toMatchObject({
				owner: "ana",
			});
		});
	},
);
