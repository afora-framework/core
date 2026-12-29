/**
 * The published 27.1.0-rc.4 as a process of its own, beside the current
 * source on one database (`../../two-versions.test.ts`). It takes one JSON
 * request a line on stdin and answers one a line on stdout. Its application is
 * the one of `record.ts`, without `nickname`: the key the next version adds.
 */
import { Database } from "bun:sqlite";
import { readFileSync, realpathSync } from "node:fs";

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

const TABLES = {
	User: [User, "users"],
	Post: [Post, "posts"],
	Ticket: [Ticket, "tickets"],
	Voucher: [Voucher, "vouchers"],
	Note: [Note, "notes"],
} as const;

/** What a migration of a table of `drizzleTableOf` runs, as `record.ts`. */
function ddlOf(table: any, postgres: boolean): string[] {
	const config = (postgres ? pg.getTableConfig : lite.getTableConfig)(table);
	const quoted = (column: any) => `"${column.name}"`;
	const lines = config.columns.map((column: any) => {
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
		...(config.indexes as any[]).map(
			({ config: index }) =>
				`CREATE ${index.unique ? "UNIQUE " : ""}INDEX "${index.name}" ON "${config.name}" (${index.columns.map(quoted).join(", ")})`,
		),
	];
}

/** The store of the case, its schema made by this version. */
async function providerOf(at: {
	readonly store: "sqlite" | "postgres" | "dynamodb";
	readonly target: string;
	readonly endpoint?: string;
}) {
	if (at.store === "dynamodb") {
		const client = new aws.DynamoDBClient({
			endpoint: at.endpoint,
			region: "local",
			credentials: { accessKeyId: "local", secretAccessKey: "local" },
		});
		await client.send(
			new aws.CreateTableCommand({
				TableName: at.target,
				BillingMode: "PAY_PER_REQUEST",
				AttributeDefinitions: ["pk", "sk", "gsi1pk", "gsi1sk"].map(
					(AttributeName) => ({ AttributeName, AttributeType: "S" }),
				),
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
		return dynamoDbProvider({ table: at.target, client, indexes: ["gsi1"] });
	}
	const postgres = at.store === "postgres";
	const tables: Record<string, any> = {};
	const ddl: string[] = [];
	for (const [key, [entity, name]] of Object.entries(TABLES)) {
		tables[key] = drizzleTableOf(entity as never, {
			dialect: at.store,
			name,
			...(key === "Post" && {
				indexes: { byAuthor: { where: ["author"], orderBy: "title" } },
			}),
		});
		ddl.push(...ddlOf(tables[key], postgres));
	}
	if (postgres) {
		const client = new SQL(at.target, { max: 2 });
		for (const statement of ddl) await client.unsafe(statement);
		return drizzleProvider({
			db: onPostgres({ client }),
			tables,
			migrations: "apply",
		});
	}
	const db = new Database(at.target, { create: true });
	db.run("PRAGMA journal_mode = WAL");
	db.run("PRAGMA busy_timeout = 10000");
	for (const statement of ddl) db.run(statement);
	return drizzleProvider({
		db: onSqlite(db),
		tables,
		migrations: "apply",
	});
}

const plain = (value: unknown) =>
	value === undefined ? null : JSON.parse(JSON.stringify(value));

let app: any;
/** A user read and kept, to update once someone else changed it. */
let held: any;

const YEARS = 60 * 60 * 24 * 365 * 30;

const ops: Record<string, (...args: any[]) => unknown> = {
	/** Which package answers: its version, and where it was found. */
	hello: () => {
		const manifest = realpathSync(
			Bun.resolveSync("@afora/core/package.json", import.meta.dirname),
		);
		return {
			pid: process.pid,
			path: manifest,
			version: JSON.parse(readFileSync(manifest, "utf8")).version,
		};
	},
	open: async (at: Parameters<typeof providerOf>[0]) => {
		const provider = await providerOf(at);
		const sql = at.store !== "dynamodb";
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
				refresh: ctx.refresh(Users, { token }),
			}),
		});
		app = applicationOf({
			name: "stored",
			provider,
			entities: { User, Post, Voucher, Note, ...(sql && { Ticket }) },
			repositories: {
				Users,
				Posts,
				Vouchers,
				Notes,
				...(sql && { Tickets }),
			},
			commands: { Accounts },
		} as any);
		await app.migrate({ mode: "apply" });
		return plain(schemaLockOf(app.describe()));
	},
	command: async (name: string, input: object) =>
		plain(await app.commands.Accounts.run(name, input)),
	call: async (repository: string, method: string, ...args: unknown[]) =>
		plain(await app.repositories[repository][method](...args)),
	createPost: async (authorId: string, title: string) => {
		const author = await app.repositories.Users.findById(authorId);
		return plain(
			await app.repositories.Posts.create({ author, title, views: 0 }),
		);
	},
	rename: async (id: string, name: string) => {
		const user = await app.repositories.Users.findById(id);
		user.change.name(name);
		return plain(await app.repositories.Users.update(user));
	},
	hold: async (id: string) => {
		held = await app.repositories.Users.findById(id);
		return plain(held);
	},
	updateHeld: async (name: string) => {
		held.change.name(name);
		return plain(await app.repositories.Users.update(held));
	},
};

for await (const line of console) {
	if (line === "") continue;
	const { id, op, args } = JSON.parse(line);
	let answer: object;
	try {
		answer = { id, value: await ops[op]?.(...args) };
	} catch (error) {
		const { name, message } = error as Error;
		answer = { id, error: { name, message } };
	}
	process.stdout.write(`${JSON.stringify(answer)}\n`);
}
process.exit(0);
