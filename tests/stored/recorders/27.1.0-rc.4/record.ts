/**
 * Writes `../../fixtures/27.1.0-rc.4` with the published 27.1.0-rc.4. Run once, from a
 * copy of `tests/stored` outside the repository:
 *
 *     cp -R tests/stored $TMP/stored && cd $TMP/stored/recorders/27.1.0-rc.4
 *     bun install --frozen-lockfile --ignore-scripts
 *     AFORA_POSTGRES_URL=... DYNAMODB_ENDPOINT=... bun record.ts
 *     cp -R $TMP/stored/fixtures/27.1.0-rc.4 <repository>/tests/stored/fixtures/
 */
import { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
	assertPublished,
	dumpDynamoDb,
	dumpPostgres,
	dumpSqlite,
	refuseExisting,
	writeFixtures,
} from "../../dump";

const VERSION = "27.1.0-rc.4";
/** The commit the tag v27.1.0-rc.4 names. */
const COMMIT = "fbc31565663eadea50b667d39f5a10d70126b95a";
const folder = join(import.meta.dirname, "../../fixtures", VERSION);
refuseExisting(folder);
assertPublished(import.meta.dirname, VERSION);

const postgresUrl = process.env.AFORA_POSTGRES_URL;
const endpoint = process.env.DYNAMODB_ENDPOINT;
if (!postgresUrl || !endpoint)
	throw new Error("Set AFORA_POSTGRES_URL and DYNAMODB_ENDPOINT.");

const core = await import("@afora/core");
const { schemaLockOf } = await import("@afora/core/adapters");
const { drizzleProvider, drizzleTableOf } = await import("@afora/drizzle");
const { dynamoDbProvider } = await import("@afora/dynamodb");
const aws = await import("@aws-sdk/client-dynamodb");
const { SQL } = await import("bun");
const { drizzle: onSqlite } = await import("drizzle-orm/bun-sqlite");
const { drizzle: onPostgres } = await import("drizzle-orm/bun-sql");
const lite = await import("drizzle-orm/sqlite-core");
const pg = await import("drizzle-orm/pg-core");
const {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	Serial,
} = core;

const recordedAt = new Date();
/** Fake, fixed, and long enough for HS256. */
const JWT_SECRET = "stored-fixtures-fake-secret-0123456789";
process.env.STORED_JWT_SECRET = JWT_SECRET;
const YEARS = 60 * 60 * 24 * 365 * 30;
const PASSWORD = "Not-a-real-password-27";

// ── the application ─────────────────────────────────────────────────────────

class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		slug: ctx.slug,
		age: ctx.optional.integer,
		active: ctx.optional.boolean,
		balance: ctx.optional.number,
		tags: ctx.listOf(ctx.string),
		address: ctx.optionalOf(
			blueprintOf((c) => ({ city: c.string, zip: c.optional.string })),
		),
		bornAt: ctx.optional.dateTime,
		phone: ctx.optional.string,
		nickname: ctx.optional.string,
	})),
	{
		name: "User",
		versioned: true,
		change: ["name", "active", "age"],
		sensitive: ["phone"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

class Post extends entityOf(
	blueprintOf((ctx) => ({
		author: User,
		title: ctx.string,
		views: ctx.integer,
	})),
	{ name: "Post", change: ["title", "views"] },
) {}

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Ticket", id: Serial, unique: ["title"] },
) {}

class Voucher extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string, until: ctx.dateTime })),
	{ name: "Voucher", unique: ["code"], expires: { at: "until" } },
) {}

class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text.with({ renamedFrom: "name" }),
		locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
	})),
	{ name: "Note", schemaVersion: 2 },
) {}

/** An entity another provider wrote by hand, which `app.migrate` moves. */
class Imported extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string, label: ctx.string })),
	{ name: "Imported", unique: ["code"] },
) {}

// ── tables of `drizzleTableOf`, with their DDL ──────────────────────────────

const TABLES = {
	User: [User, "users"],
	Post: [Post, "posts"],
	Ticket: [Ticket, "tickets"],
	Voucher: [Voucher, "vouchers"],
	Note: [Note, "notes"],
} as const;

/** The column `app.migrate` adds, so the tables are made without it. */
const ADDED = "nickname";

/** What a migration of a table of `drizzleTableOf` runs. */
function ddlOf(table: any, postgres: boolean): string[] {
	const config = (postgres ? pg.getTableConfig : lite.getTableConfig)(table);
	const quoted = (column: any) => `"${column.name}"`;
	const lines = config.columns
		.filter((column: any) => column.name !== ADDED)
		.map((column: any) => {
			const identity = column.generatedIdentity
				? ` GENERATED ${column.generatedIdentity.type === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY`
				: "";
			const primary = column.primary
				? ` PRIMARY KEY${column.autoIncrement && !postgres ? " AUTOINCREMENT" : ""}`
				: "";
			const unique = column.isUnique
				? ` CONSTRAINT "${column.uniqueName}" UNIQUE`
				: "";
			return `${quoted(column)} ${column.getSQLType()}${identity}${primary}${column.notNull && !column.primary ? " NOT NULL" : ""}${unique}`;
		});
	for (const constraint of config.uniqueConstraints as any[])
		lines.push(`UNIQUE (${constraint.columns.map(quoted).join(", ")})`);
	return [
		`CREATE TABLE "${config.name}" (${lines.join(", ")})`,
		...(config.indexes as any[]).map(({ config: index }) => {
			if (index.where || index.columns.some((column: any) => !column.name))
				throw new Error(`An index of ${config.name} is not of plain columns.`);
			return `CREATE ${index.unique ? "UNIQUE " : ""}INDEX "${index.name}" ON "${config.name}" (${index.columns.map(quoted).join(", ")})`;
		}),
	];
}

function derivedTables(postgres: boolean) {
	const tables: Record<string, any> = {};
	const ddl: string[] = [];
	for (const [key, [entity, name]] of Object.entries(TABLES)) {
		tables[key] = drizzleTableOf(entity as never, {
			dialect: postgres ? "postgres" : "sqlite",
			name,
			...(key === "Post" && {
				indexes: { byAuthor: { where: ["author"], orderBy: "title" } },
			}),
		});
		ddl.push(...ddlOf(tables[key], postgres));
	}
	return { tables, ddl };
}

// ── what is written, the same on every store ────────────────────────────────

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const byId = (a: { id: unknown }, b: { id: unknown }) =>
	String(a.id).localeCompare(String(b.id), "en", { numeric: true });
const all = (items: readonly any[]) => plain(items).sort(byId);

async function record(provider: any, serial: boolean) {
	const Users = repositoryOf({
		entity: User,
		deletion: "soft",
		actions: [
			"create",
			"findById",
			"findByEmail",
			"findBySlug",
			"findMany",
			"findCursor",
			"update",
			"delete",
			"restore",
		],
	});
	const Posts = repositoryOf({
		entity: Post,
		relations: [Users],
		deletion: "soft",
		indexes: { byAuthor: { where: ["author"], orderBy: "title" } },
		actions: ["create", "findById", "findMany", "findCursor", "increment"],
	});
	const Tickets = repositoryOf({
		entity: Ticket,
		actions: ["create", "findMany", "findByTitle", "delete"],
	});
	const Vouchers = repositoryOf({
		entity: Voucher,
		actions: ["create", "findMany", "findByCode"],
	});
	const Notes = repositoryOf({
		entity: Note,
		actions: ["create", "findById", "findMany"],
	});
	const token = {
		secret: { env: "STORED_JWT_SECRET" },
		issuer: "stored",
		expiresIn: YEARS,
		refresh: { expiresIn: YEARS },
	};
	const Accounts = commandOf({
		name: "Accounts",
		useCases: (ctx) => ({
			register: ctx.register(Users),
			login: ctx.login(Users, { token }),
		}),
	});
	const app = applicationOf({
		name: "stored",
		provider,
		entities: {
			User,
			Post,
			Voucher,
			Note,
			...(serial ? { Ticket } : {}),
		},
		repositories: {
			Users,
			Posts,
			Vouchers,
			Notes,
			...(serial ? { Tickets } : {}),
		},
		commands: { Accounts },
	});
	const lock = plain(schemaLockOf(app.describe()));
	const before = plain(lock);
	delete before.entities.User.fields[ADDED];
	await app.migrate({ mode: "apply", lock: before });

	const repos = app.repositories as any;
	const registered = await (app.commands as any).Accounts.run("register", {
		email: "ana@example.com",
		password: PASSWORD,
		name: "Ana",
		slug: "ana",
		age: 31,
		active: true,
		balance: 10.5,
		tags: ["a", "é ç", ""],
		address: { city: "Recife", zip: "50000-000" },
		bornAt: "1995-04-01T12:00:00.000Z",
		phone: "+55 81 00000-0000",
		nickname: "aninha",
	});
	const ana = await repos.Users.findById(registered.item.id);
	const others: Record<string, any> = {};
	for (const [name, age] of [
		["Bia", 25],
		["Caio", undefined],
		["Duda", 40],
		["Eva", 19],
	] as const) {
		const { item } = await (app.commands as any).Accounts.run("register", {
			email: `${name.toLowerCase()}@example.com`,
			password: PASSWORD,
			name,
			slug: name.toLowerCase(),
			age,
			tags: [],
		});
		others[name] = await repos.Users.findById(item.id);
	}
	others.Caio.change.name("Caio Lima");
	await repos.Users.update(others.Caio);
	await repos.Users.delete(others.Eva);
	await repos.Users.restore(await repos.Users.delete(others.Duda));

	const first = await repos.Posts.create({
		author: ana,
		title: "First",
		views: 0,
	});
	await repos.Posts.increment(first.id, { views: 7 });
	await repos.Posts.create({ author: ana, title: "Second", views: 2 });
	await repos.Posts.create({ author: others.Bia, title: "Third", views: 0 });

	let deletedHighest: number | undefined;
	if (serial) {
		await repos.Tickets.create({ title: "one" });
		await repos.Tickets.create({ title: "two" });
		const last = await repos.Tickets.create({ title: "three" });
		await repos.Tickets.delete(last);
		deletedHighest = last.id;
	}

	await repos.Vouchers.create({
		code: "LIVE",
		until: "2100-01-01T00:00:00.000Z",
	});
	await repos.Vouchers.create({
		code: "OVER",
		until: "2000-01-01T00:00:00.000Z",
	});
	await repos.Notes.create({ title: "Olá", locale: "en" });
	await repos.Notes.create({ title: "Second", locale: "pt" });

	const session = await (app.commands as any).Accounts.run("login", {
		email: "ana@example.com",
		password: PASSWORD,
	});

	const cursorOf = async (repository: string, query: object) => {
		const page = await repos[repository].findCursor(query);
		const next = await repos[repository].findCursor({
			...query,
			after: page.next,
		});
		if (!page.next || next.items.length === 0)
			throw new Error(`The cursor of ${repository} leads nowhere.`);
		return {
			repository,
			query,
			after: page.next,
			ids: next.items.map((item: any) => item.id),
		};
	};

	return {
		lock,
		held: {
			users: all(await repos.Users.findMany({ withDeleted: true })),
			posts: all(await repos.Posts.findMany({ withDeleted: true })),
			vouchers: all(await repos.Vouchers.findMany({ withExpired: true })),
			liveVouchers: all(await repos.Vouchers.findMany({})),
			notes: all(await repos.Notes.findMany({})),
			...(serial && {
				tickets: all(await repos.Tickets.findMany({})),
				deletedHighest,
			}),
			cursors: [
				await cursorOf("Users", { orderBy: [{ key: "name" }], limit: 2 }),
				await cursorOf("Users", {
					orderBy: [{ key: "age", direction: "desc" }],
					limit: 2,
				}),
				await cursorOf("Posts", {
					orderBy: [{ key: "createdAt", direction: "desc" }],
					limit: 1,
				}),
			],
			accounts: {
				userId: ana.id,
				email: "ana@example.com",
				password: PASSWORD,
				token: session.token,
				refreshToken: session.refreshToken,
			},
		},
	};
}

// ── the three stores ────────────────────────────────────────────────────────

async function sqlite() {
	const path = join(import.meta.dirname, "record.sqlite");
	const db = new Database(path, { create: true });
	const { tables, ddl } = derivedTables(false);
	for (const statement of ddl) db.run(statement);
	const provider = drizzleProvider({
		db: onSqlite(db),
		tables,
		migrations: "apply",
	});
	const result = await record(provider, true);
	const dump = dumpSqlite(db);
	db.close();
	await rm(path);
	return { ...result, dump };
}

async function postgres() {
	const name = `stored_record_27_1_0_rc_4_${process.pid}`;
	const admin = new SQL(postgresUrl as string);
	await admin.unsafe(`CREATE DATABASE ${name}`);
	const url = new URL(postgresUrl as string);
	url.pathname = `/${name}`;
	const client = new SQL(url.href);
	try {
		const { tables, ddl } = derivedTables(true);
		for (const statement of ddl) await client.unsafe(statement);
		const provider = drizzleProvider({
			db: onPostgres({ client }),
			tables,
			migrations: "apply",
		});
		const result = await record(provider, true);
		return { ...result, dump: await dumpPostgres(client) };
	} finally {
		await client.close();
		await admin.unsafe(`DROP DATABASE ${name}`);
		await admin.close();
	}
}

/** Writes one entity in a layout of another provider, then lets the package move it. */
async function moveLegacy(
	client: InstanceType<typeof aws.DynamoDBClient>,
	TableName: string,
) {
	const id = "01900000-0000-7000-8000-000000000001";
	const put = (Item: Record<string, any>) =>
		client.send(new aws.PutItemCommand({ TableName, Item }));
	await put({
		pk: { S: "OLD#Imported" },
		sk: { S: id },
		data: {
			M: {
				id: { S: id },
				createdAt: { S: "2026-01-01T00:00:00.000Z" },
				code: { S: "A1" },
				label: { S: "moved" },
			},
		},
	});
	await put({
		pk: { S: "OLDU#Imported#code" },
		sk: { S: "A1" },
		id: { S: id },
	});
	const Importeds = repositoryOf({
		entity: Imported,
		actions: ["findById", "findByCode", "findMany"],
	});
	const app = applicationOf({
		name: "legacy",
		provider: dynamoDbProvider({
			table: TableName,
			client,
			indexes: false,
			legacy: {
				entityPk: () => "OLD#Imported",
				markerPk: (_context, key) => `OLDU#Imported#${key}`,
				markerSk: (value) => String(value),
			},
		}),
		entities: { Imported },
		repositories: { Importeds },
	});
	await app.migrate({ mode: "apply" });
	const found = await (app.repositories.Importeds as any).findByCode("A1");
	if (found?.id !== id) throw new Error("The legacy entity was not moved.");
	return [plain(found)];
}

async function dynamodb() {
	const TableName = `stored-record-27-1-0-rc-4-${process.pid}`;
	const client = new aws.DynamoDBClient({
		endpoint,
		region: "local",
		credentials: { accessKeyId: "local", secretAccessKey: "local" },
	});
	await client.send(
		new aws.CreateTableCommand({
			TableName,
			BillingMode: "PAY_PER_REQUEST",
			AttributeDefinitions: [
				{ AttributeName: "pk", AttributeType: "S" },
				{ AttributeName: "sk", AttributeType: "S" },
				{ AttributeName: "gsi1pk", AttributeType: "S" },
				{ AttributeName: "gsi1sk", AttributeType: "S" },
			],
			KeySchema: [
				{ AttributeName: "pk", KeyType: "HASH" },
				{ AttributeName: "sk", KeyType: "RANGE" },
			],
			GlobalSecondaryIndexes: [
				{
					IndexName: "gsi1",
					KeySchema: [
						{ AttributeName: "gsi1pk", KeyType: "HASH" },
						{ AttributeName: "gsi1sk", KeyType: "RANGE" },
					],
					Projection: { ProjectionType: "ALL" },
				},
			],
		}),
	);
	try {
		const result = await record(
			dynamoDbProvider({ table: TableName, client, indexes: ["gsi1"] }),
			false,
		);
		const imported = await moveLegacy(client, TableName);
		Object.assign(result.held, { imported });
		const { Table } = await client.send(
			new aws.DescribeTableCommand({ TableName }),
		);
		const { Items = [], LastEvaluatedKey } = await client.send(
			new aws.ScanCommand({ TableName, ConsistentRead: true }),
		);
		if (LastEvaluatedKey) throw new Error("The table takes more than a page.");
		return { ...result, dump: dumpDynamoDb(Table as never, Items) };
	} finally {
		await client.send(new aws.DeleteTableCommand({ TableName }));
		client.destroy();
	}
}

// One after the other: the entities and `process.env` are shared.
const stores = {
	sqlite: await sqlite(),
	postgres: await postgres(),
	dynamodb: await dynamodb(),
};

await writeFixtures(folder, { version: VERSION, commit: COMMIT }, recordedAt, {
	"sqlite.json": stores.sqlite.dump,
	"postgres.json": stores.postgres.dump,
	"dynamodb.json": stores.dynamodb.dump,
	"held.json": {
		jwtSecret: JWT_SECRET,
		lock: stores.sqlite.lock,
		sqlite: stores.sqlite.held,
		postgres: stores.postgres.held,
		dynamodb: stores.dynamodb.held,
	},
});
console.log(`recorded ${VERSION}`);
