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
} from "@aws-sdk/lib-dynamodb";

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
 * of items by `pk` and `sk`, `Get`, `BatchGet`, `Query` by partition, `Scan`,
 * `Put`, `Delete` and transactions, where `attribute_not_exists(pk)` and
 * `attribute_exists(pk)` are the only conditions it checks (a failed one
 * cancels the whole transaction as DynamoDB does). It counts the commands
 * it got by name.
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

	const failsCondition = (
		table: Map<string, Item>,
		key: { pk?: unknown; sk?: unknown },
		expression: string | undefined,
	) => {
		if (expression === undefined) return false;
		const exists = table.has(keyOf(key));
		if (expression.includes("attribute_not_exists(pk)") && exists) return true;
		if (expression.includes("attribute_exists(pk)") && !exists) return true;
		return false;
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
			return { Item: tableOf(input.TableName).get(keyOf(input.Key)) };
		}
		if (command instanceof BatchGetCommand) {
			const responses: Record<string, Item[]> = {};
			for (const [table, request] of Object.entries<any>(input.RequestItems)) {
				responses[table] = (request.Keys as Item[])
					.map((key) => tableOf(table).get(keyOf(key)))
					.filter((item): item is Item => item !== undefined);
			}
			return { Responses: responses };
		}
		if (command instanceof QueryCommand) {
			const values = Object.values(input.ExpressionAttributeValues ?? {});
			const items = [...tableOf(input.TableName).values()]
				.filter((item) => values.includes(item.pk))
				.sort((a, b) => (String(a.sk) < String(b.sk) ? -1 : 1));
			const limit = input.Limit as number | undefined;
			return { Items: limit === undefined ? items : items.slice(0, limit) };
		}
		if (command instanceof ScanCommand) {
			return { Items: [...tableOf(input.TableName).values()] };
		}
		if (command instanceof PutCommand) {
			const table = tableOf(input.TableName);
			if (failsCondition(table, input.Item, input.ConditionExpression))
				throw conditional();
			table.set(keyOf(input.Item), input.Item);
			return {};
		}
		if (command instanceof DeleteCommand) {
			const table = tableOf(input.TableName);
			if (failsCondition(table, input.Key, input.ConditionExpression))
				throw conditional();
			table.delete(keyOf(input.Key));
			return {};
		}
		if (command instanceof TransactWriteCommand) {
			const items = input.TransactItems as Record<string, any>[];
			const failed = items.map((item) => {
				const part = item.Put ?? item.Delete ?? item.ConditionCheck;
				const key = item.Put ? item.Put.Item : part.Key;
				return failsCondition(
					tableOf(part.TableName),
					key,
					part.ConditionExpression,
				);
			});
			if (failed.some(Boolean)) throw cancel(failed);
			for (const item of items) {
				if (item.Put)
					tableOf(item.Put.TableName).set(keyOf(item.Put.Item), item.Put.Item);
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
