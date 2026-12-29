// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/** The work and the accounts of beta 7, on the three stores. */
import { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as core from "@afora/core";
import * as adapters from "@afora/core/adapters";
import * as experimental from "@afora/core/experimental";
import * as drizzle from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import * as aws from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import { declareWork } from "../../app/work";
import { dumpDynamoDb, dumpPostgres, dumpSqlite } from "../../dump";
import { recordAccounts } from "./accounts";
import { recordWork } from "./delivery";

const lib = { core, experimental, adapters, drizzle };

async function record(provider: unknown, sql: boolean) {
	const work = declareWork(lib, { provider, sql });
	await work.app.migrate({ mode: "apply" });
	const accounts = await recordAccounts(work, sql);
	// Last: what it leaves pending is what the reader runs.
	return { accounts, delivery: await recordWork(work, sql, experimental) };
}

/** A SQL provider whose tables are those of the application. */
function sqlProvider(db: unknown, dialect: "sqlite" | "postgres") {
	const { tables } = declareWork(lib, {
		provider: core.inMemoryProvider(),
		sql: true,
	});
	return drizzle.drizzleProvider({
		db: db as never,
		tables: tables(dialect),
		migrations: "apply",
		createTables: true,
	});
}

async function sqlite() {
	const path = join(import.meta.dirname, "work.sqlite");
	const db = new Database(path, { create: true });
	const held = await record(sqlProvider(onSqlite(db), "sqlite"), true);
	const dump = dumpSqlite(db);
	db.close();
	await rm(path);
	return { held, dump };
}

async function postgres(postgresUrl: string) {
	const name = `stored_record_beta7_work_${process.pid}`;
	const admin = new SQL(postgresUrl);
	await admin.unsafe(`CREATE DATABASE ${name}`);
	const url = new URL(postgresUrl);
	url.pathname = `/${name}`;
	const client = new SQL(url.href);
	try {
		const held = await record(
			sqlProvider(onPostgres({ client }), "postgres"),
			true,
		);
		return { held, dump: await dumpPostgres(client) };
	} finally {
		await client.close();
		await admin.unsafe(`DROP DATABASE ${name}`);
		await admin.close();
	}
}

async function dynamodb(endpoint: string) {
	const TableName = `stored-record-beta7-work-${process.pid}`;
	const client = new aws.DynamoDBClient({
		endpoint,
		region: "local",
		credentials: { accessKeyId: "local", secretAccessKey: "local" },
	});
	const gsis = ["gsi1", "gsi2", "gsi3"];
	await client.send(
		new aws.CreateTableCommand({
			TableName,
			BillingMode: "PAY_PER_REQUEST",
			AttributeDefinitions: [
				"pk",
				"sk",
				...gsis.flatMap((gsi) => [`${gsi}pk`, `${gsi}sk`]),
			].map((AttributeName) => ({ AttributeName, AttributeType: "S" })),
			KeySchema: [
				{ AttributeName: "pk", KeyType: "HASH" },
				{ AttributeName: "sk", KeyType: "RANGE" },
			],
			GlobalSecondaryIndexes: gsis.map((gsi) => ({
				IndexName: gsi,
				KeySchema: [
					{ AttributeName: `${gsi}pk`, KeyType: "HASH" },
					{ AttributeName: `${gsi}sk`, KeyType: "RANGE" },
				],
				Projection: { ProjectionType: "ALL" },
			})),
		}),
	);
	try {
		const held = await record(
			dynamoDbProvider({ table: TableName, client, indexes: gsis }),
			false,
		);
		const { Table } = await client.send(
			new aws.DescribeTableCommand({ TableName }),
		);
		const { Items = [], LastEvaluatedKey } = await client.send(
			new aws.ScanCommand({ TableName, ConsistentRead: true }),
		);
		if (LastEvaluatedKey) throw new Error("The table takes more than a page.");
		return { held, dump: dumpDynamoDb(Table as never, Items) };
	} finally {
		await client.send(new aws.DeleteTableCommand({ TableName }));
		client.destroy();
	}
}

/** One store after the other: the entities and `process.env` are shared. */
export async function recordApplication(at: {
	readonly postgresUrl: string;
	readonly endpoint: string;
}) {
	return {
		sqlite: await sqlite(),
		postgres: await postgres(at.postgresUrl),
		dynamodb: await dynamodb(at.endpoint),
	};
}
