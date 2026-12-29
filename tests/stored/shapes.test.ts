// biome-ignore-all lint/suspicious/noExplicitAny: the applications are declared per version, so their types are not known here
/**
 * The current source writes every shape it stores, and the shapes are those of
 * `shapes.json`: a renamed key, a changed type, a new required key or a change
 * of what a digest is computed from fails here.
 */
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import * as drizzle from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import {
	CreateTableCommand,
	DeleteTableCommand,
	DescribeTableCommand,
	ScanCommand,
} from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import * as adapters from "../../src/adapters";
import { digestOfSecret, sha256Of } from "../../src/core/auth/secret";
import { tickKeyOf } from "../../src/core/delivery/cron";
import { flagBucket } from "../../src/core/flags/sha256";
import { limitKeyOf } from "../../src/core/limits/limit";
import { sequenceCounterOf } from "../../src/core/repository/sequence";
import * as experimental from "../../src/experimental";
import * as core from "../../src/index";
import { declare, type Rename } from "./app/repositories";
import { declareWork, WORK_PASSWORD } from "./app/work";
import { dumpDynamoDb, dumpPostgres, dumpSqlite } from "./dump";
import { recordAccounts } from "./recorders/27.2.0-beta.7/accounts";
import { recordWork } from "./recorders/27.2.0-beta.7/delivery";
import {
	cursorShape,
	differences,
	dynamoShape,
	kindOf,
	sqlShape,
	tokenShape,
} from "./shapes";
import {
	available,
	dynamoClient,
	postgresUrl,
	STORES,
	type Store,
} from "./stores";

setDefaultTimeout(120_000);

const lib = { core, experimental, adapters, drizzle };
const SNAPSHOT = `${import.meta.dirname}/shapes.json`;
/** Fake, fixed: 32 bytes of one value, in base64. */
const KEY = `stored-a:${btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))}`;

const WHAT_TO_DO = `The stored shapes are not those of tests/stored/shapes.json.
A row, a key or a token that an earlier version wrote must still be read:
  - a new key has to be optional, or declared with \`fill\` or \`upgrade\`;
  - a renamed key needs \`renamedFrom\`;
  - a changed key pattern or digest needs the old one read too.
Then run tests/stored/read.test.ts and read-work.test.ts, which must pass
without a change to a fixture, and rewrite the snapshot on purpose:
  AFORA_UPDATE_SHAPES=1 bun test ./tests/stored/shapes.test.ts
`;

afterAll(() => {
	delete process.env.AFORA_ENCRYPTION_KEYS;
	core.resetRuntime();
});

/** A provider over an empty store, how to dump it, and how to drop it. */
async function emptyStore(
	store: Store,
	tables: (dialect: "sqlite" | "postgres") => Record<string, unknown>,
	gsis: readonly string[],
) {
	const name = `stored_shapes_${process.pid}_${Math.floor(Math.random() * 1e9)}`;
	const sqlProvider = (db: unknown, dialect: "sqlite" | "postgres") =>
		drizzle.drizzleProvider({
			db: db as never,
			tables: tables(dialect) as never,
			migrations: "apply",
			createTables: true,
		});
	if (store === "sqlite") {
		const db = new Database(":memory:");
		return {
			provider: sqlProvider(onSqlite(db), "sqlite"),
			shape: async () => sqlShape(dumpSqlite(db)),
			drop: async () => db.close(),
		};
	}
	if (store === "postgres") {
		const admin = new SQL(postgresUrl as string, { max: 1 });
		await admin.unsafe(`CREATE DATABASE ${name}`);
		const url = new URL(postgresUrl as string);
		url.pathname = `/${name}`;
		const connection = new SQL(url.href, { max: 2 });
		return {
			provider: sqlProvider(onPostgres({ client: connection }), "postgres"),
			shape: async () => sqlShape(await dumpPostgres(connection)),
			drop: async () => {
				await connection.close();
				await admin.unsafe(`DROP DATABASE ${name}`);
				await admin.close();
			},
		};
	}
	const client = dynamoClient();
	const TableName = name.replaceAll("_", "-");
	await client.send(
		new CreateTableCommand({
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
	return {
		provider: dynamoDbProvider({
			table: TableName,
			client,
			indexes: gsis as string[],
		}),
		shape: async () => {
			const { Table } = await client.send(
				new DescribeTableCommand({ TableName }),
			);
			const { Items = [] } = await client.send(
				new ScanCommand({ TableName, ConsistentRead: true }),
			);
			return dynamoShape(dumpDynamoDb(Table as never, Items) as never);
		},
		drop: async () => {
			await client.send(new DeleteTableCommand({ TableName }));
			client.destroy();
		},
	};
}

/** Every repository shape, written by the current source. */
async function repositoryShapes(store: Store, rename?: Rename) {
	process.env.AFORA_ENCRYPTION_KEYS = KEY;
	core.resetRuntime();
	const sql = store !== "dynamodb";
	const { tables, application } = declare("27.2.0-beta.7", rename);
	const { provider, shape, drop } = await emptyStore(store, tables, [
		"gsi1",
		"gsi2",
	]);
	try {
		const { app, inProject } = application(provider, sql);
		await app.migrate({ mode: "apply" });
		const lock = adapters.schemaLockOf(app.describe());
		const { Users, Posts, Tickets, Vouchers, Notes } = app.repositories;
		const { item } = await app.commands.Accounts.run("register", {
			email: "ana@example.com",
			password: WORK_PASSWORD,
			name: "Ana",
			slug: "ana",
			age: 31,
			active: true,
			balance: 10.5,
			tags: ["a"],
			address: { city: "Recife", zip: "50000-000" },
			bornAt: "1995-04-01T12:00:00.000Z",
			phone: "+55 81 00000-0000",
			nickname: "aninha",
		});
		const author = await Users.findById(item.id);
		await app.commands.Accounts.run("register", {
			email: "bia@example.com",
			password: WORK_PASSWORD,
			name: "Bia",
			slug: "bia",
			tags: [],
		});
		const title = rename ? "heading" : "title";
		for (const text of ["First", "Second"])
			await Posts.create({ author, [title]: text, views: 0 });
		if (sql) await Tickets.create({ title: "one" });
		await Vouchers.create({
			code: "LIVE",
			until: "2100-01-01T00:00:00.000Z",
		});
		await Notes.create({ title: "Olá", locale: "en" });
		await inProject("p1", (docs) =>
			docs.create({
				slug: "home",
				title: "São Paulo",
				body: "a walking guide",
				secret: "a secret",
				notes: ["first"],
			}),
		);
		const page = await Users.findCursor({
			orderBy: [{ key: "name" }],
			limit: 1,
		});
		return {
			lock: JSON.parse(JSON.stringify(lock)),
			cursor: cursorShape(page.next),
			rows: await shape(),
		};
	} finally {
		await drop();
	}
}

/** Every shape of work and accounts, written by the current source. */
async function workShapes(store: Store) {
	core.resetRuntime();
	const sql = store !== "dynamodb";
	const { tables } = declareWork(lib, {
		provider: core.inMemoryProvider(),
		sql: true,
	});
	const { provider, shape, drop } = await emptyStore(store, tables, [
		"gsi1",
		"gsi2",
		"gsi3",
	]);
	try {
		const work = declareWork(lib, { provider, sql });
		await work.app.migrate({ mode: "apply" });
		const accounts = await recordAccounts(work, sql);
		await recordWork(work, sql, experimental);
		// The key of the delivery of one endpoint, with the endpoint it is of.
		const keyed = (await work.deliveries()).filter(
			(row: any) => row.kind === "publish" && row.key,
		);
		expect(keyed.length > 0).toBe(sql);
		for (const row of keyed) {
			const [from, digest, ...more] = row.key.split(":");
			expect([from, more]).toEqual([
				expect.stringMatching(/^[0-9a-f-]{36}$/),
				[],
			]);
			expect(digest).toBe(await sha256Of(row.payload.endpoint));
		}
		return {
			// The names and values the entities of afora may hold.
			lock: JSON.parse(
				JSON.stringify(adapters.schemaLockOf(work.app.describe())),
			),
			tokens: {
				access: tokenShape(accounts.ana.token),
				refresh: tokenShape(accounts.ana.refreshToken),
				challenge: kindOf(accounts.bia.openChallenge),
			},
			strings: {
				apiKey: kindOf(accounts.apiKey.replace("stored_fixture_", "")),
				resetToken: kindOf(accounts.reset.open),
				linkToken: kindOf(accounts.link.open?.token),
				recoveryCode: accounts.bia.recoveryCodes[0].replaceAll(/\w/g, "x"),
			},
			rows: await shape(),
		};
	} finally {
		await drop();
	}
}

/** What is computed from fixed inputs, which a row holds only the result of. */
async function computed() {
	return {
		secretDigest: await digestOfSecret("use", "secret"),
		tickKey: tickKeyOf("tick", Date.parse("2027-01-01T09:05:00.000Z")),
		attemptsKey: await limitKeyOf("attempts", "login", "email", [
			"ana@example.com",
		]),
		counterId: sequenceCounterOf(
			{ sequences: { number: { per: "projectId" } } } as never,
			"number",
			{ projectId: "p1" },
		).id,
		flagBuckets: ["a", "b", "c"].map((subject) =>
			flagBucket("flag", "salt", subject),
		),
	};
}

/** Held to the snapshot, or written there when it was asked. */
async function expectSnapshot(section: string, shape: unknown) {
	const file = Bun.file(SNAPSHOT);
	const snapshot = (await file.exists()) ? await file.json() : {};
	const now = JSON.parse(JSON.stringify(shape));
	if (process.env.AFORA_UPDATE_SHAPES) {
		snapshot[section] = now;
		await Bun.write(SNAPSHOT, `${JSON.stringify(snapshot, null, "\t")}\n`);
		return;
	}
	const changed = differences(snapshot[section], now, section);
	if (changed.length > 0)
		throw new Error(`${WHAT_TO_DO}\n${changed.join("\n")}`);
}

for (const store of STORES) {
	describe.skipIf(!available[store])(`stored shapes on ${store}`, () => {
		it("the stored shapes are those of the snapshot (#696)", async () => {
			await expectSnapshot(`repositories on ${store}`, {
				...(await repositoryShapes(store)),
			});
			await expectSnapshot(`work on ${store}`, await workShapes(store));
		});
	});
}

it("what is computed from fixed inputs is as recorded (#696)", async () => {
	await expectSnapshot("computed", await computed());
});

it("a renamed key, a changed type and a new required key are told (#696)", async () => {
	const written = await repositoryShapes("sqlite");
	const renamed = await repositoryShapes("sqlite", { evolution: false });
	const told = differences(written, renamed).join("\n");
	expect(told).toContain("rows.tables.posts.title");
	expect(told).toContain("rows.tables.posts.heading");

	// A type and a new required key, in a copy of the statements and the lock.
	const copy = structuredClone(written) as any;
	copy.rows.tables.posts.views = "string";
	copy.lock.entities.Post.fields.extra = { optional: false };
	expect(differences(written, copy)).toEqual([
		'lock.entities.Post.fields.extra: absent is now {"optional":false}',
		expect.stringContaining("rows.tables.posts.views"),
	]);
});
