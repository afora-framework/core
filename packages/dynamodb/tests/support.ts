import {
	CreateTableCommand,
	DeleteTableCommand,
	DynamoDBClient,
	type GlobalSecondaryIndex,
} from "@aws-sdk/client-dynamodb";
import {
	BatchGetCommand,
	DeleteCommand,
	DynamoDBDocumentClient,
	GetCommand,
	PutCommand,
	QueryCommand,
	ScanCommand,
	TransactWriteCommand,
	UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { assertUsed, meets, updated } from "./expressions";

/** DynamoDB Local, when `DYNAMODB_ENDPOINT` is set (see the README of the package). */
export const endpoint = process.env.DYNAMODB_ENDPOINT;

export const localClient = new DynamoDBClient({
	endpoint: endpoint ?? "http://localhost:8000",
	region: process.env.AWS_REGION ?? "local",
	credentials: { accessKeyId: "local", secretAccessKey: "local" },
});

const created: string[] = [];
let sequence = 0;

/** The GSIs of the layout: `gsiN` on the attributes `gsiNpk` and `gsiNsk`, strings. */
export const GSI_COUNT = 5;

/** A fresh table on DynamoDB Local, with or without the GSIs `gsi1` to `gsi5`. */
export async function freshTable(
	options: { readonly gsis?: boolean } = {},
): Promise<string> {
	sequence += 1;
	const TableName = `afora-dynamodb-${Date.now()}-${sequence}`;
	created.push(TableName);
	const gsis = options.gsis ?? true;
	const positions = Array.from({ length: GSI_COUNT }, (_, i) => i + 1);
	await localClient.send(
		new CreateTableCommand({
			TableName,
			BillingMode: "PAY_PER_REQUEST",
			AttributeDefinitions: [
				{ AttributeName: "pk", AttributeType: "S" },
				{ AttributeName: "sk", AttributeType: "S" },
				...(gsis
					? positions.flatMap((n) => [
							{ AttributeName: `gsi${n}pk`, AttributeType: "S" as const },
							{ AttributeName: `gsi${n}sk`, AttributeType: "S" as const },
						])
					: []),
			],
			KeySchema: [
				{ AttributeName: "pk", KeyType: "HASH" },
				{ AttributeName: "sk", KeyType: "RANGE" },
			],
			...(gsis
				? {
						GlobalSecondaryIndexes: positions.map(
							(n): GlobalSecondaryIndex => ({
								IndexName: `gsi${n}`,
								KeySchema: [
									{ AttributeName: `gsi${n}pk`, KeyType: "HASH" },
									{ AttributeName: `gsi${n}sk`, KeyType: "RANGE" },
								],
								Projection: { ProjectionType: "ALL" },
							}),
						),
					}
				: {}),
		}),
	);
	return TableName;
}

export async function dropTables(): Promise<void> {
	if (!endpoint) return;
	await Promise.all(
		created.map((TableName) =>
			localClient.send(new DeleteTableCommand({ TableName })).catch(() => {}),
		),
	);
}

type Item = Record<string, unknown>;
type Responder = (command: unknown) => unknown | Promise<unknown>;

/**
 * A document client that sends nothing: every command goes to `responder`
 * (which gives the response, `{}` when it is left out) and is recorded.
 */
export function recordingClient(responder: Responder = () => ({})) {
	const commands: unknown[] = [];
	const client = DynamoDBDocumentClient.from(
		new DynamoDBClient({
			region: "us-east-1",
			endpoint: "http://127.0.0.1:9",
			credentials: { accessKeyId: "test", secretAccessKey: "test" },
		}),
	);
	client.send = (async (command: unknown) => {
		commands.push(command);
		return (await responder(command)) ?? {};
	}) as never;
	const named = (type: abstract new (...args: never[]) => unknown) =>
		commands.filter((command) => command instanceof type) as {
			input: Record<string, unknown>;
		}[];
	return {
		client,
		commands,
		queries: () => named(QueryCommand),
		/** Every item written by a Put, alone or in a transaction. */
		puts: (): Item[] =>
			[
				...named(PutCommand).map((command) => command.input.Item),
				...named(TransactWriteCommand).flatMap((command) =>
					(
						(command.input.TransactItems ?? []) as {
							Put?: { Item: Item };
						}[]
					).map((item) => item.Put?.Item),
				),
			].filter((item): item is Item => item !== undefined),
	};
}

/**
 * A DynamoDB with just enough behavior for the layout of the provider: tables
 * of items by `pk` and `sk`, `Get`, `BatchGet`, `Query` (of the table or of a
 * GSI, page by page), `Scan`, `Put`, `Delete`, `Update` and transactions,
 * with their expressions evaluated (`expressions.ts`): a failed condition
 * cancels the whole transaction as DynamoDB does. Each command runs at once,
 * so two never conflict. It counts the commands it got by name.
 */
export function miniDynamo(seed: Record<string, readonly Item[]> = {}) {
	const tables = new Map<string, Map<string, Item>>();
	const keyOf = (item: { pk?: unknown; sk?: unknown }) =>
		`${item.pk}\u0000${item.sk}`;
	const tableOf = (name: string) => {
		const existing = tables.get(name);
		if (existing) return existing;
		const table = new Map<string, Item>();
		tables.set(name, table);
		return table;
	};
	for (const [name, items] of Object.entries(seed))
		for (const item of items) tableOf(name).set(keyOf(item), item);
	const counts: Record<string, number> = {};

	/** Whether the condition of `input`, a write of the item at `key`, fails. */
	const failsCondition = (input: Record<string, any>, key: Item): boolean => {
		assertUsed(input);
		if (input.ConditionExpression === undefined) return false;
		const item = tableOf(input.TableName).get(keyOf(key));
		return !meets(item, input.ConditionExpression, input);
	};
	const cancel = (reasons: boolean[]) =>
		Object.assign(new Error("Transaction cancelled."), {
			name: "TransactionCanceledException",
			CancellationReasons: reasons.map((failed) => ({
				Code: failed ? "ConditionalCheckFailed" : "None",
			})),
		});
	const conditional = () =>
		Object.assign(new Error("The conditional request failed."), {
			name: "ConditionalCheckFailedException",
		});

	const send = async (command: unknown): Promise<unknown> => {
		const name = (command as { constructor: { name: string } }).constructor
			.name;
		counts[name] = (counts[name] ?? 0) + 1;
		const input = (command as { input: Record<string, any> }).input;
		if (command instanceof GetCommand) {
			return {
				Item: structuredClone(tableOf(input.TableName).get(keyOf(input.Key))),
			};
		}
		if (command instanceof BatchGetCommand) {
			const responses: Record<string, Item[]> = {};
			for (const [table, request] of Object.entries<any>(input.RequestItems)) {
				responses[table] = (request.Keys as Item[])
					.map((key) => tableOf(table).get(keyOf(key)))
					.filter((item): item is Item => item !== undefined);
			}
			return { Responses: structuredClone(responses) };
		}
		if (command instanceof QueryCommand) {
			assertUsed(input);
			const [pk, sk] = input.IndexName
				? [`${input.IndexName}pk`, `${input.IndexName}sk`]
				: ["pk", "sk"];
			const order = (item: Item) => Buffer.from(String(item[sk]));
			const backward = input.ScanIndexForward === false;
			const compare = (a: Item, b: Item) =>
				Buffer.compare(order(a), order(b)) * (backward ? -1 : 1);
			const start = input.ExclusiveStartKey as Item | undefined;
			if (start && !meets(start, input.KeyConditionExpression, input))
				throw new Error("The provided starting key is outside the range.");
			const items = [...tableOf(input.TableName).values()]
				.filter(
					(item) =>
						item[pk] !== undefined &&
						meets(item, input.KeyConditionExpression, input) &&
						(start === undefined || compare(item, start) > 0),
				)
				.sort(compare);
			const limit = (input.Limit as number | undefined) ?? items.length;
			const page = items.slice(0, limit);
			const last = page.at(-1);
			return {
				Items: structuredClone(page),
				Count: page.length,
				...(items.length > limit && last !== undefined
					? {
							LastEvaluatedKey: {
								pk: last.pk,
								sk: last.sk,
								[pk]: last[pk],
								[sk]: last[sk],
							},
						}
					: {}),
			};
		}
		if (command instanceof ScanCommand) {
			return { Items: [...tableOf(input.TableName).values()] };
		}
		if (command instanceof PutCommand) {
			const table = tableOf(input.TableName);
			if (failsCondition(input, input.Item)) throw conditional();
			table.set(keyOf(input.Item), input.Item);
			return {};
		}
		if (command instanceof DeleteCommand) {
			const table = tableOf(input.TableName);
			if (failsCondition(input, input.Key)) throw conditional();
			table.delete(keyOf(input.Key));
			return {};
		}
		if (command instanceof UpdateCommand) {
			if (failsCondition(input, input.Key)) throw conditional();
			const table = tableOf(input.TableName);
			const item = updated(
				table.get(keyOf(input.Key)) ?? input.Key,
				input.UpdateExpression,
				input,
			);
			table.set(keyOf(item), item);
			return { Attributes: item };
		}
		if (command instanceof TransactWriteCommand) {
			const items = input.TransactItems as Record<string, any>[];
			const failed = items.map((item) => {
				const part =
					item.Put ?? item.Delete ?? item.Update ?? item.ConditionCheck;
				return failsCondition(part, item.Put ? part.Item : part.Key);
			});
			const keys = items.map((item) => {
				const part =
					item.Put ?? item.Delete ?? item.Update ?? item.ConditionCheck;
				return `${part.TableName}\u0000${keyOf(item.Put ? part.Item : part.Key)}`;
			});
			if (new Set(keys).size !== keys.length)
				throw new Error(
					"A transaction cannot have two operations on one item.",
				);
			if (failed.some(Boolean)) throw cancel(failed);
			for (const item of items) {
				if (item.Put)
					tableOf(item.Put.TableName).set(keyOf(item.Put.Item), item.Put.Item);
				if (item.Update) {
					const table = tableOf(item.Update.TableName);
					const key = keyOf(item.Update.Key);
					table.set(
						key,
						updated(
							table.get(key) ?? item.Update.Key,
							item.Update.UpdateExpression,
							item.Update,
						),
					);
				}
				if (item.Delete)
					tableOf(item.Delete.TableName).delete(keyOf(item.Delete.Key));
			}
			return {};
		}
		throw new Error(`miniDynamo does not handle ${name}.`);
	};

	const { client, commands } = recordingClient(send);
	return {
		client,
		commands,
		counts,
		/** The items of `table`, sorted by key. */
		items: (table: string): Item[] =>
			[...tableOf(table).values()].sort((a, b) =>
				keyOf(a) < keyOf(b) ? -1 : 1,
			),
		get: (table: string, pk: string, sk: string): Item | undefined =>
			tableOf(table).get(keyOf({ pk, sk })),
		put: (table: string, item: Item) => tableOf(table).set(keyOf(item), item),
	};
}
