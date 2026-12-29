/** What beta 7 stores of repositories, on the three stores. */
import { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resetRuntime,
	Serial,
	useCaseOf,
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import {
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import * as aws from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import { dumpDynamoDb, dumpPostgres, dumpSqlite } from "../../dump";

/** Fake, fixed: 32 bytes of one value, in base64. */
const fakeKey = (id: string, byte: number) =>
	`${id}:${btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)))}`;
const OLD_KEY = fakeKey("stored-a", 1);
const NEW_KEY = fakeKey("stored-b", 2);
const ENCRYPTION_KEYS = `${NEW_KEY},${OLD_KEY}`;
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
		seq: ctx.sequence(),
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

/** Scoped, numbered inside its project, searched, folded and encrypted. */
class Doc extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
		slug: ctx.string,
		title: ctx.string,
		body: ctx.optional.string,
		secret: ctx.string,
		notes: ctx.optionalOf(ctx.listOf(ctx.string)),
	})),
	{ name: "Doc", unique: ["slug"], encrypted: ["secret", "notes"] },
) {}

/** The indexes every store serves; `words` is for those that search. */
const INDEXES = {
	byTitle: { where: ["projectId"], startsWith: "title" },
	byNumber: { where: ["projectId"], orderBy: "number" },
} as const;
const WORDS = {
	words: { where: [], search: ["title", "body"], language: "english" },
} as const;

/** The column `app.migrate` adds: dropped once the tables are made. */
const ADDED = "nickname";

function tablesOf(dialect: "sqlite" | "postgres") {
	const table = (entity: object, name: string, options = {}) =>
		drizzleTableOf(entity, { dialect, name, ...options });
	return {
		User: table(User, "users"),
		Post: table(Post, "posts", {
			indexes: { byAuthor: { where: ["author"], orderBy: "title" } },
		}),
		Ticket: table(Ticket, "tickets"),
		Voucher: table(Voucher, "vouchers"),
		Note: table(Note, "notes"),
		Doc: table(Doc, "docs", {
			scope: "projectId",
			text: ["title"],
			indexes: { ...INDEXES, ...WORDS },
		}),
		afora_sequences: drizzleSequencesTable(dialect),
	};
}

// ── what is written, the same on every store ────────────────────────────────

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const byId = (a: { id: unknown }, b: { id: unknown }) =>
	String(a.id).localeCompare(String(b.id), "en", { numeric: true });
const all = (items: readonly any[]) => plain(items).sort(byId);

async function record(
	provider: any,
	/** SQL: it assigns ids and searches, and its column `nickname` is added. */
	sql?: { readonly dropColumn: () => PromiseLike<unknown> },
) {
	const serial = sql !== undefined;
	process.env.AFORA_ENCRYPTION_KEYS = OLD_KEY;
	resetRuntime();
	const Docs = repositoryOf({
		entity: Doc,
		scope: { key: "projectId", context: "projectId" },
		text: ["title"],
		indexes: (sql ? { ...INDEXES, ...WORDS } : INDEXES) as typeof INDEXES,
		actions: [
			"create",
			"findById",
			"findBySlug",
			"findMany",
			"findCursor",
			"update",
			"delete",
			...(sql ? (["search"] as never[]) : []),
		],
	});
	let work: (docs: any) => Promise<unknown>;
	let given: unknown;
	class InProject extends useCaseOf({
		name: "InProject",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ done: ctx.boolean })),
		context: blueprintOf((ctx) => ({ projectId: ctx.string })),
		dependencies: { docs: Docs },
	}) {
		override async execute() {
			given = await work(this.dependencies.docs);
			return { done: true };
		}
	}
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
	const Accounts = commandOf({
		name: "Accounts",
		useCases: (ctx) => ({
			register: ctx.register(Users),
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
			Doc,
			...(serial ? { Ticket } : {}),
		},
		repositories: {
			Users,
			Posts,
			Vouchers,
			Notes,
			Docs,
			...(serial ? { Tickets } : {}),
		},
		useCases: { InProject },
		commands: { Accounts },
	});
	const inProject = async <Result>(
		projectId: string,
		run: (docs: any) => Promise<Result>,
	): Promise<Result> => {
		work = run;
		await (app.useCases as any).InProject.run({}, { context: { projectId } });
		return given as Result;
	};
	const lock = plain(schemaLockOf(app.describe()));
	const before = plain(lock);
	delete before.entities.User.fields[ADDED];
	// The tables are made whole, then the database goes back to the shape of
	// `before`, so that the second run has a plan to apply and to journal.
	if (sql) {
		await app.migrate({ mode: "apply" });
		await sql.dropColumn();
	}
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

	/** Two docs of `projectId` after the highest of three was removed. */
	const docsOf = async (projectId: string) => {
		for (const [slug, title] of [
			["home", "São Paulo guide"],
			["about", "Sao Tomé notes"],
			["gone", "Removed page"],
		] as const) {
			await inProject(projectId, (docs) =>
				docs.create({
					slug,
					title,
					body: `${title}: a walking guide of ${projectId}`,
					secret: `secret of ${slug} in ${projectId}`,
					notes: slug === "home" ? ["first", "ç"] : undefined,
				}),
			);
		}
		const last = await inProject(projectId, (docs) =>
			docs.findBySlug("gone"),
		);
		await inProject(projectId, (docs: any) => docs.delete(last));
		return inProject(projectId, async (docs) => {
			const items = await docs.findMany({});
			const found = async (where: object) =>
				(await docs.findMany({ where })).map((doc: any) => doc.id).sort();
			const cursor = await docs.findCursor({
				orderBy: [{ key: "number" }],
				limit: 1,
			});
			const next = await docs.findCursor({
				orderBy: [{ key: "number" }],
				limit: 1,
				after: cursor.next,
			});
			if (!cursor.next || next.items.length === 0)
				throw new Error("The cursor of Docs leads nowhere.");
			return {
				// `toJSON` masks the encrypted keys, so they are held beside it.
				items: all(
					items.map((doc: any) => ({
						...plain(doc),
						secret: doc.secret,
						notes: doc.notes ?? null,
					})),
				),
				startsWithSao: await found({ title: { startsWith: "sao" } }),
				search: sql
					? (await docs.search("guide")).items.map((doc: any) => doc.id).sort()
					: undefined,
				cursor: {
					query: { orderBy: [{ key: "number" }], limit: 1 },
					after: cursor.next,
					ids: next.items.map((doc: any) => doc.id),
				},
				deletedHighest: last.number,
			};
		});
	};
	const p1 = await docsOf("p1");
	// The second project is written under the newer key: both are read back.
	process.env.AFORA_ENCRYPTION_KEYS = ENCRYPTION_KEYS;
	resetRuntime();
	const p2 = await docsOf("p2");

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
			docs: { p1, p2 },
			accounts: { userId: ana.id, email: "ana@example.com", password: PASSWORD },
		},
	};
}

// ── the three stores ────────────────────────────────────────────────────────

async function sqlite() {
	const path = join(import.meta.dirname, "record.sqlite");
	const db = new Database(path, { create: true });
	const provider = drizzleProvider({
		db: onSqlite(db),
		tables: tablesOf("sqlite"),
		migrations: "apply",
		createTables: true,
	});
	const result = await record(provider, {
		dropColumn: async () => db.run(`ALTER TABLE users DROP COLUMN ${ADDED}`),
	});
	const dump = dumpSqlite(db);
	db.close();
	await rm(path);
	return { ...result, dump };
}

async function postgres(postgresUrl: string) {
	const name = `stored_record_beta7_${process.pid}`;
	const admin = new SQL(postgresUrl);
	await admin.unsafe(`CREATE DATABASE ${name}`);
	const url = new URL(postgresUrl);
	url.pathname = `/${name}`;
	const client = new SQL(url.href);
	try {
		const provider = drizzleProvider({
			db: onPostgres({ client }),
			tables: tablesOf("postgres"),
			migrations: "apply",
			createTables: true,
		});
		const result = await record(provider, {
			dropColumn: () =>
				client.unsafe(`ALTER TABLE users DROP COLUMN ${ADDED}`),
		});
		return { ...result, dump: await dumpPostgres(client) };
	} finally {
		await client.close();
		await admin.unsafe(`DROP DATABASE ${name}`);
		await admin.close();
	}
}

async function dynamodb(endpoint: string) {
	const TableName = `stored-record-beta7-${process.pid}`;
	const client = new aws.DynamoDBClient({
		endpoint,
		region: "local",
		credentials: { accessKeyId: "local", secretAccessKey: "local" },
	});
	const gsis = ["gsi1", "gsi2"];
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
		const result = await record(
			dynamoDbProvider({ table: TableName, client, indexes: gsis }),
		);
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

/** One store after the other: the entities and `process.env` are shared. */
export async function recordRepositories(at: {
	readonly postgresUrl: string;
	readonly endpoint: string;
}) {
	return {
		sqlite: await sqlite(),
		postgres: await postgres(at.postgresUrl),
		dynamodb: await dynamodb(at.endpoint),
		encryptionKeys: ENCRYPTION_KEYS,
	};
}
