import { afterAll, describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	blueprintOf,
	Exception,
	entityOf,
	memoryLogProvider,
	repositoryOf,
	Serial,
	Std,
	useCaseOf,
} from "@afora/core";
import {
	type IRepositoryProvider,
	problemOf,
	type RepositoryContext,
	type SchemaPlan,
	schemaLockOf,
} from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { providerContract } from "@afora/core/testing";
import { PGlite } from "@electric-sql/pglite";
import { is, SQL } from "drizzle-orm";
import {
	bigint,
	boolean,
	getTableConfig,
	integer,
	jsonb,
	PgDialect,
	pgTable,
	serial,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import {
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

const accountTable = (name: string) =>
	pgTable(name, {
		id: text("id").primaryKey(),
		email: text("email").unique(),
		name: text("name"),
		nameFolded: text("name_folded"),
		age: integer("age"),
		active: boolean("active"),
		address: jsonb("address"),
		tags: jsonb("tags"),
		group: integer("group"),
		n: integer("n"),
		visits: integer("visits"),
		version: integer("version"),
		deletedAt: text("deletedAt"),
		expiresAt: text("expiresAt"),
		schemaVersion: integer("schema_version"),
	});

/** One PGlite instance (Postgres compiled to WASM) serves every case; each gets fresh tables. */
const client = new PGlite();
let round = 0;

// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());

async function freshDatabase() {
	round += 1;
	const names = {
		Accounts: `accounts_${round}`,
		One: `one_${round}`,
		Two: `two_${round}`,
	};
	for (const table of Object.values(names)) {
		await client.exec(
			`CREATE TABLE ${table} (id text PRIMARY KEY, email text UNIQUE, name text, name_folded text, age integer, active boolean, address jsonb, tags jsonb, "group" integer, n integer, visits integer, version integer, "deletedAt" text, "expiresAt" text, schema_version integer)`,
		);
	}
	const serials = `serials_${round}`;
	await client.exec(
		`CREATE TABLE ${serials} (id serial PRIMARY KEY, email text UNIQUE, name text)`,
	);
	const localized = `localized_accounts_${round}`;
	await client.exec(
		`CREATE TABLE ${localized} (id text PRIMARY KEY, "group" integer, title jsonb, rank jsonb)`,
	);
	const scoped = `scoped_accounts_${round}`;
	await client.exec(
		`CREATE TABLE ${scoped} (id text PRIMARY KEY, "tenantId" text, email text, name text, visits integer, version integer, "deletedAt" text, "expiresAt" text)`,
	);
	await client.exec(
		`CREATE UNIQUE INDEX ${scoped}_tenant_email ON ${scoped} ("tenantId", email)`,
	);
	const numbered = `numbered_accounts_${round}`;
	await client.exec(
		`CREATE TABLE ${numbered} (id text PRIMARY KEY, "tenantId" text, "parentId" text, name text, number bigint, "deletedAt" text); CREATE TABLE IF NOT EXISTS afora_sequences (counter text PRIMARY KEY, value bigint NOT NULL)`,
	);
	return {
		db: drizzle(client),
		tables: {
			LocalizedAccounts: pgTable(localized, {
				id: text("id").primaryKey(),
				group: integer("group"),
				title: jsonb("title"),
				rank: jsonb("rank"),
			}),
			NumberedAccounts: pgTable(numbered, {
				id: text("id").primaryKey(),
				tenantId: text("tenantId"),
				parentId: text("parentId"),
				name: text("name"),
				number: bigint("number", { mode: "number" }),
				deletedAt: text("deletedAt"),
			}),
			ScopedAccounts: pgTable(
				scoped,
				{
					id: text("id").primaryKey(),
					tenantId: text("tenantId"),
					email: text("email"),
					name: text("name"),
					visits: integer("visits"),
					version: integer("version"),
					deletedAt: text("deletedAt"),
					expiresAt: text("expiresAt"),
				},
				(table) => [
					uniqueIndex(`${scoped}_tenant_email`).on(table.tenantId, table.email),
				],
			),
			Accounts: accountTable(names.Accounts),
			One: accountTable(names.One),
			Two: accountTable(names.Two),
			Serials: pgTable(serials, {
				id: serial("id").primaryKey(),
				email: text("email").unique(),
				name: text("name"),
			}),
		},
	};
}

providerContract(
	{ describe, it, expect },
	async () => drizzleProvider(await freshDatabase()),
	{ indexes: true },
);

describe("repositoryOf on Postgres", () => {
	it("updates, soft deletes, restores and increments over a GENERATED ALWAYS identity", async () => {
		const {
			bigint,
			blueprintOf,
			entityOf,
			repositoryOf,
			Serial,
			UnsupportedIdentity,
		} = {
			...(await import("@afora/core")),
			...(await import("drizzle-orm/pg-core")),
		};
		await client.exec(
			`CREATE TABLE counters (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, name text NOT NULL, views integer NOT NULL)`,
		);
		const counters = pgTable("counters", {
			id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
			createdAt: text("createdAt").notNull(),
			updatedAt: text("updatedAt"),
			deletedAt: text("deletedAt"),
			name: text("name").notNull(),
			views: integer("views").notNull(),
		});
		class Counter extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, views: ctx.integer })),
			{ id: Serial, change: ["name", "views"] },
		) {}
		const Counters = repositoryOf({
			entity: Counter,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Counter: counters },
			}),
			actions: [
				"create",
				"findById",
				"update",
				"delete",
				"restore",
				"increment",
			],
			deletion: "soft",
		});
		const counter = await Counters.create({ name: "home", views: 0 });
		expect(counter.id).toBe(1);
		await Counters.update(counter.change.name("start"));
		expect((await Counters.findById(1))?.name).toBe("start");
		expect((await Counters.increment(1, { views: 2 })).views).toBe(2);
		await Counters.delete(1);
		expect(await Counters.findById(1)).toBeUndefined();
		expect((await Counters.restore(1)).name).toBe("start");
		expect((await Counters.findById(1))?.views).toBe(2);
		// An id of its own would leave the identity behind.
		await expect(
			Counters.create(new Counter({ id: 7, name: "x", views: 0 })),
		).rejects.toThrow(UnsupportedIdentity);

		await client.exec(
			`CREATE TABLE huge (id bigint GENERATED ALWAYS AS IDENTITY (START WITH 9007199254740993) PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, name text NOT NULL, views integer NOT NULL)`,
		);
		const huge = pgTable("huge", {
			id: bigint("id", { mode: "bigint" })
				.primaryKey()
				.generatedAlwaysAsIdentity(),
			createdAt: text("createdAt").notNull(),
			updatedAt: text("updatedAt"),
			deletedAt: text("deletedAt"),
			name: text("name").notNull(),
			views: integer("views").notNull(),
		});
		const Huge = repositoryOf({
			entity: Counter,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Counter: huge },
			}),
			actions: ["create"],
		});
		// Beyond Number.MAX_SAFE_INTEGER: refused, not rounded to another id.
		await expect(Huge.create({ name: "big", views: 0 })).rejects.toThrow(
			UnsupportedIdentity,
		);
	});

	it("stores Serial entities in an identity column, and pages by cursor", async () => {
		const { blueprintOf, entityOf, repositoryOf, Serial } = await import(
			"@afora/core"
		);
		await client.exec(
			`CREATE TABLE tickets (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, title text NOT NULL)`,
		);
		const tickets = pgTable("tickets", {
			id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
			createdAt: text("createdAt").notNull(),
			updatedAt: text("updatedAt"),
			deletedAt: text("deletedAt"),
			title: text("title").notNull(),
		});
		class Ticket extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ id: Serial },
		) {}
		const Tickets = repositoryOf({
			entity: Ticket,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Ticket: tickets },
			}),
			actions: ["create", "findById", "findCursor"],
		});
		const made: number[] = [];
		for (let index = 1; index <= 10; index++) {
			made.push((await Tickets.create({ title: `T${index}` })).id);
		}
		expect(made).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect((await Tickets.findById(10))?.title).toBe("T10");
		const first = await Tickets.findCursor({ limit: 9 });
		const rest = await Tickets.findCursor({ limit: 9, after: first.next });
		expect(rest.items.map((ticket) => ticket.id)).toEqual([10]);
	});

	it("stores entities with uuid ids and rolls a command back", async () => {
		const { blueprintOf, commandOf, entityOf, repositoryOf, useCaseOf } =
			await import("@afora/core");
		const { uuid, timestamp } = await import("drizzle-orm/pg-core");
		const members = pgTable("members", {
			id: uuid("id").primaryKey(),
			createdAt: timestamp("createdAt", { mode: "date", withTimezone: true }),
			updatedAt: timestamp("updatedAt", { mode: "date", withTimezone: true }),
			deletedAt: timestamp("deletedAt", { mode: "date", withTimezone: true }),
			name: text("name").notNull(),
		});
		await client.exec(
			`CREATE TABLE members (id uuid PRIMARY KEY, "createdAt" timestamptz, "updatedAt" timestamptz, "deletedAt" timestamptz, name text NOT NULL)`,
		);
		class Member extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
		) {}
		const Members = repositoryOf({
			entity: Member,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Member: members },
			}),
			actions: ["create", "count", "findMany"],
		});
		class Join extends useCaseOf({
			name: "Join",
			blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
			response: blueprintOf((ctx) => ({ total: ctx.integer })),
			dependencies: { members: Members },
		}) {
			override async execute({ members = this.dependencies.members } = {}) {
				await members.create(new Member(this.input));
				if (this.input.name === "Fail") throw new Error("boom");
				return { total: await members.count() };
			}
		}
		const Commands = commandOf({
			name: "Commands",
			transaction: true,
			useCases: { join: Join },
		});
		expect(await Commands.run("join", { name: "Ana" })).toEqual({ total: 1 });
		await expect(Commands.run("join", { name: "Fail" })).rejects.toBeDefined();
		expect(await Members.count()).toBe(1);
		const [ana] = await Members.findMany({ orderBy: [{ key: "createdAt" }] });
		expect(ana?.name).toBe("Ana");
	});

	it("leaves expired rows out over a timestamp column", async () => {
		const { blueprintOf, entityOf, repositoryOf } = await import("@afora/core");
		const { uuid, timestamp } = await import("drizzle-orm/pg-core");
		const stamp = (name: string) =>
			timestamp(name, { mode: "date", withTimezone: true });
		const sessions = pgTable("sessions", {
			id: uuid("id").primaryKey(),
			createdAt: stamp("createdAt"),
			updatedAt: stamp("updatedAt"),
			deletedAt: stamp("deletedAt"),
			expiresAt: stamp("expiresAt"),
			name: text("name").notNull(),
		});
		await client.exec(
			`CREATE TABLE sessions (id uuid PRIMARY KEY, "createdAt" timestamptz, "updatedAt" timestamptz, "deletedAt" timestamptz, "expiresAt" timestamptz, name text NOT NULL)`,
		);
		class Session extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ name: "Session", expires: { after: { minutes: 5 } } },
		) {}
		const Sessions = repositoryOf({
			entity: Session,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Session: sessions },
			}),
			actions: ["create", "count", "findMany"],
		});
		const old = new Date(Date.now() - 10 * 60_000).toISOString();
		await Sessions.create(new Session({ name: "old", createdAt: old }));
		await Sessions.create({ name: "new" });
		expect((await Sessions.findMany()).map((s) => s.name)).toEqual(["new"]);
		expect(await Sessions.count()).toBe(1);
		expect(await Sessions.count({ withExpired: true })).toBe(2);
	});
});

describe("migrate on Postgres", () => {
	it("applies the plan, maps the schema version and runs again as a no-op", async () => {
		const { blueprintOf, entityOf } = await import("@afora/core");
		await client.exec(
			`CREATE TABLE articles (id text PRIMARY KEY, name text, legacy text); INSERT INTO articles VALUES ('a1', 'Old', 'x')`,
		);
		const articles = pgTable("articles", {
			id: text("id").primaryKey(),
			title: text("title"),
			published: boolean("published").notNull().default(false),
			meta: jsonb("meta"),
			version: integer("schema_version"),
		});
		class Article extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ name: "Article" },
		) {}
		const context = {
			entity: Article,
			name: "ArticleRepository",
			unique: ["id"],
			env: {},
			schema: { version: 2, key: "$v", previousNames: [] },
		} as unknown as RepositoryContext;
		const base = {
			entity: "Article",
			class: "automatic",
			satisfied: true,
			destructive: false,
		} as const;
		const plan = (destructive: boolean): SchemaPlan => ({
			entity: "Article",
			destructive,
			changes: [
				{ ...base, key: "title", change: "renamed", from: "name" },
				{ ...base, key: "published", change: "added-required" },
				{ ...base, key: "meta", change: "added-optional" },
				{ ...base, key: "legacy", change: "removed", destructive: true },
			],
		});
		const provider = drizzleProvider({
			db: drizzle(client),
			tables: { Article: articles },
			migrations: "apply",
		});
		const columns = async () =>
			(
				await client.query<{ column_name: string }>(
					`SELECT column_name FROM information_schema.columns WHERE table_name = 'articles' ORDER BY ordinal_position`,
				)
			).rows.map((row) => row.column_name);

		await provider.migrate?.(context, plan(false));
		expect(await columns()).toEqual([
			"id",
			"title",
			"legacy",
			"published",
			"meta",
			"schema_version",
		]);
		await provider.migrate?.(context, plan(false));
		await provider.migrate?.(context, plan(true));
		expect(await columns()).toEqual([
			"id",
			"title",
			"published",
			"meta",
			"schema_version",
		]);

		expect(await provider.findOne(context, { where: { id: "a1" } })).toEqual({
			id: "a1",
			title: "Old",
			published: false,
		});
		const data = { id: "a2", title: "New", published: true, $v: 2 };
		await provider.insert(context, data);
		expect(await provider.findOne(context, { where: { id: "a2" } })).toEqual(
			data,
		);
		expect(
			(
				await client.query<{ schema_version: number }>(
					`SELECT schema_version FROM articles WHERE id = 'a2'`,
				)
			).rows,
		).toEqual([{ schema_version: 2 }]);
	});

	it("drops a unique key made a constraint by drizzle-kit, or an index", async () => {
		const { blueprintOf, entityOf } = await import("@afora/core");
		// drizzle-kit declares `.unique()` as a named UNIQUE constraint.
		await client.exec(
			`CREATE TABLE handles (id text PRIMARY KEY, slug text, CONSTRAINT "handles_slug_unique" UNIQUE("slug")); CREATE TABLE codes (id text PRIMARY KEY, slug text); CREATE UNIQUE INDEX "codes_slug_unique" ON codes (slug)`,
		);
		const tableWithSlug = (name: string) =>
			pgTable(name, { id: text("id").primaryKey(), slug: text("slug") });
		class Handle extends entityOf(
			blueprintOf((ctx) => ({ slug: ctx.string })),
			{ name: "Handle" },
		) {}
		const contextOf = (name: string) =>
			({
				entity: Handle,
				name,
				unique: ["id"],
				env: {},
			}) as unknown as RepositoryContext;
		const plan: SchemaPlan = {
			entity: "Handle",
			destructive: false,
			changes: [
				{
					entity: "Handle",
					class: "automatic",
					satisfied: true,
					destructive: false,
					key: "slug",
					change: "unique-removed",
				},
			],
		};
		const provider = drizzleProvider({
			db: drizzle(client),
			tables: {
				Handles: tableWithSlug("handles"),
				Codes: tableWithSlug("codes"),
			},
			migrations: "apply",
		});
		await provider.migrate?.(contextOf("Handles"), plan);
		await provider.migrate?.(contextOf("Codes"), plan);
		for (const table of ["handles", "codes"]) {
			await client.exec(
				`INSERT INTO ${table} VALUES ('1', 'same'), ('2', 'same')`,
			);
		}
		// And again, with nothing left to drop.
		await provider.migrate?.(contextOf("Handles"), plan);
	});
});

// Tables derived from entities (drizzleTableOf).

/**
 * One column of an index as drizzle-kit writes it: a column with its order
 * and nulls, an expression as it is (ascending, nulls last left unsaid).
 */
function indexColumnOf(column: unknown): string {
	if (is(column, SQL))
		return new PgDialect().sqlToQuery(column, "indexes" as never).sql;
	const { name, indexConfig } = column as {
		name: string;
		indexConfig?: { order?: string; nulls?: string; opClass?: string };
	};
	// As drizzle-kit writes it: an operator class stands in for order and nulls.
	if (indexConfig?.opClass) return `"${name}" ${indexConfig.opClass}`;
	const order = indexConfig?.order === "desc" ? " DESC" : "";
	const nulls =
		indexConfig?.nulls === undefined ||
		(indexConfig.nulls === "last" && order === "")
			? ""
			: ` NULLS ${indexConfig.nulls.toUpperCase()}`;
	return `"${name}"${order}${nulls}`;
}

/** The CREATE TABLE and CREATE INDEX statements of a derived Postgres table. */
function createStatementsOf(table: unknown): string[] {
	const config = getTableConfig(table as never);
	const columns = config.columns.map((column) => {
		const parts = [`"${column.name}"`, column.getSQLType()];
		const identity = (column as { generatedIdentity?: { type: string } })
			.generatedIdentity;
		if (identity)
			parts.push(`GENERATED ${identity.type.toUpperCase()} AS IDENTITY`);
		if (column.primary) parts.push("PRIMARY KEY");
		if (column.notNull && !column.primary) parts.push("NOT NULL");
		if (column.isUnique) parts.push("UNIQUE");
		return parts.join(" ");
	});
	return [
		`CREATE TABLE "${config.name}" (${columns.join(", ")})`,
		...config.indexes.map(
			(index) =>
				`CREATE ${index.config.unique ? "UNIQUE " : ""}INDEX "${index.config.name}" ON "${config.name}" (${index.config.columns
					.map(indexColumnOf)
					.join(", ")})`,
		),
	];
}

class ContractAccount extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.optionalOf(ctx.string),
		name: ctx.optionalOf(ctx.string),
		age: ctx.optionalOf(ctx.integer),
		active: ctx.optionalOf(ctx.boolean),
		address: ctx.optionalOf(
			blueprintOf((c) => ({ city: c.string, zip: c.optionalOf(c.string) })),
		),
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
		group: ctx.optionalOf(ctx.integer),
		n: ctx.optionalOf(ctx.integer),
		visits: ctx.optionalOf(ctx.integer),
	})),
	{
		name: "Accounts",
		unique: ["email"],
		versioned: true,
		expires: { after: { days: 1 } },
		schemaVersion: 2,
	},
) {}
class ContractScopedAccount extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		email: ctx.string,
		name: ctx.string,
		visits: ctx.optionalOf(ctx.integer),
	})),
	{
		name: "ScopedAccounts",
		unique: ["email"],
		versioned: true,
		expires: { after: { days: 1 } },
	},
) {}
class ContractNumberedAccount extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		parentId: ctx.string,
		name: ctx.string,
		number: ctx.sequence({ per: "parentId" }),
	})),
	{ name: "NumberedAccounts" },
) {}
class ContractSerial extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.optionalOf(ctx.string),
		name: ctx.optionalOf(ctx.string),
	})),
	{ name: "Serials", id: Serial, unique: ["email"] },
) {}

/** The localized entity of the contract kit, for its table. */
const contractI18n = localizedPluginOf({
	default: "pt",
	others: ["en", "pt-BR"],
});
class ContractLocalized extends entityOf(
	blueprintBuilderOf(
		Std,
		contractI18n,
	)((ctx) => ({
		group: ctx.integer,
		title: ctx.optionalOf(ctx.localizedOf(ctx.string)),
		rank: ctx.optionalOf(ctx.localizedOf(ctx.integer)),
	})),
	{ name: "LocalizedAccounts" },
) {}

async function derivedDatabase() {
	round += 1;
	// The kit writes rows without createdAt nor version.
	const overrides = () => ({
		createdAt: text("createdAt"),
		version: integer("version"),
	});
	const account = (name: string) =>
		drizzleTableOf(ContractAccount, {
			dialect: "postgres",
			name: `${name}_${round}`,
			overrides: overrides(),
		});
	const tables = {
		Accounts: account("derived_accounts"),
		One: account("derived_one"),
		Two: account("derived_two"),
		Serials: drizzleTableOf(ContractSerial, {
			dialect: "postgres",
			name: `derived_serials_${round}`,
			overrides: { createdAt: text("createdAt") },
		}),
		ScopedAccounts: drizzleTableOf(ContractScopedAccount, {
			dialect: "postgres",
			name: `derived_scoped_${round}`,
			scope: "tenantId",
			overrides: overrides(),
		}),
		NumberedAccounts: drizzleTableOf(ContractNumberedAccount, {
			dialect: "postgres",
			name: `derived_numbered_${round}`,
			overrides: { createdAt: text("createdAt") },
		}),
		afora_sequences: drizzleSequencesTable("postgres"),
		LocalizedAccounts: drizzleTableOf(ContractLocalized, {
			dialect: "postgres",
			name: `derived_localized_${round}`,
			indexes: {
				byTitle: { where: ["group"], orderBy: "title.en" },
				byRank: { where: ["group"], orderBy: "rank.en" },
				byName: { where: ["title.pt"] },
			},
			overrides: { createdAt: text("createdAt") },
		}),
	};
	await client.exec("DROP TABLE IF EXISTS afora_sequences");
	for (const table of Object.values(tables))
		for (const statement of createStatementsOf(table))
			await client.exec(statement);
	// Every case gets an empty journal, as the database is shared.
	await client.exec("DROP TABLE IF EXISTS afora_migrations");
	return { db: drizzle(client), tables };
}

describe("over tables derived by drizzleTableOf", () => {
	providerContract(
		{ describe, it, expect },
		async () =>
			drizzleProvider({ ...(await derivedDatabase()), migrations: "apply" }),
		{ indexes: true },
	);
});

describe("drizzleTableOf on Postgres", () => {
	it("stores and reads every kind of key, and Serial ids, through repositories", async () => {
		round += 1;
		class Team extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ name: "Team", id: Serial },
		) {}
		class Member extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.string,
				email: ctx.email,
				age: ctx.optionalOf(ctx.integer),
				score: ctx.number,
				active: ctx.boolean,
				address: ctx.optionalOf(blueprintOf((c) => ({ city: c.string }))),
				tags: ctx.listOf(ctx.string),
				team: Team,
			})),
			{ name: "Member", unique: ["email"] },
		) {}
		const tables = {
			Team: drizzleTableOf(Team, {
				dialect: "postgres",
				name: `team_${round}`,
			}),
			Member: drizzleTableOf(Member, {
				dialect: "postgres",
				name: `member_${round}`,
				indexes: { byAge: { where: ["age"], orderBy: "name" } },
			}),
		};
		for (const table of Object.values(tables))
			for (const statement of createStatementsOf(table))
				await client.exec(statement);
		const provider = drizzleProvider({ db: drizzle(client), tables });
		const Teams = repositoryOf({ entity: Team, provider, actions: ["create"] });
		const Members = repositoryOf({
			entity: Member,
			provider,
			relations: [Teams],
			actions: ["create", "findByEmail"],
		});
		const team = await Teams.create(new Team({ title: "Core" }));
		expect(typeof team.id).toBe("number");
		await Members.create(
			new Member({
				name: "Ana",
				email: "ana@example.com",
				age: 30,
				score: 9.5,
				active: true,
				address: { city: "Rio" },
				tags: ["a", "b"],
				team,
			}),
		);
		expect(
			(await Members.findByEmail("ana@example.com"))?.toJSON(),
		).toMatchObject({
			age: 30,
			score: 9.5,
			active: true,
			address: { city: "Rio" },
			tags: ["a", "b"],
			team: { id: team.id, title: "Core" },
		});
	});
});

describe("the migration journal on Postgres", () => {
	it("records each applied plan and skips it on the next run", async () => {
		round += 1;
		await client.exec("DROP TABLE IF EXISTS afora_migrations");
		const name = `note_${round}`;
		class NoteV1 extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ name: "Note" },
		) {}
		class Note extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.string,
				tags: ctx.optionalOf(ctx.listOf(ctx.string)),
			})),
			{ name: "Note" },
		) {}
		for (const statement of createStatementsOf(
			drizzleTableOf(NoteV1, { dialect: "postgres", name }),
		))
			await client.exec(statement);
		const appOf = (entity: typeof Note | typeof NoteV1) =>
			applicationOf({
				name: "notes",
				entities: { Note: entity },
				repositories: {
					Notes: repositoryOf({
						entity,
						actions: ["findMany"],
						provider: drizzleProvider({
							db: drizzle(client),
							tables: {
								Note: drizzleTableOf(Note, { dialect: "postgres", name }),
							},
							migrations: "apply",
						}),
					}),
				},
			});
		const lock = schemaLockOf(appOf(NoteV1).describe());
		const first = await appOf(Note).migrate({ mode: "apply", lock });
		expect(first.entities.Note?.alreadyApplied).toBe(false);
		const columns = await client.query<{ column_name: string }>(
			`SELECT column_name FROM information_schema.columns WHERE table_name = '${name}'`,
		);
		expect(columns.rows.map((row) => row.column_name)).toContain("tags");
		// A new provider over the same database: the journal survives.
		const again = await appOf(Note).migrate({ mode: "apply", lock });
		expect(again.entities.Note?.alreadyApplied).toBe(true);
		const journal = await client.query<{ entity: string; n: number }>(
			"SELECT entity, count(*)::int AS n FROM afora_migrations GROUP BY entity",
		);
		expect(journal.rows).toEqual([{ entity: "Note", n: 1 }]);
	});
});

/** Every text an error gives: message, `String`, JSON, stack and each field of its causes. */
function textsOf(error: unknown): string {
	const texts: string[] = [];
	for (
		let current: unknown = error, depth = 0;
		current !== undefined && current !== null && depth < 8;
		current = (current as { cause?: unknown }).cause, depth++
	) {
		texts.push(String(current), JSON.stringify(current) ?? "");
		if (typeof current === "object") {
			for (const key of Object.getOwnPropertyNames(current)) {
				const value = (current as Record<string, unknown>)[key];
				texts.push(
					typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
				);
			}
		}
	}
	texts.push(JSON.stringify(problemOf(error, { status: 500, debug: true })));
	return texts.join("\n");
}

describe("SEC-57: driver errors on Postgres", () => {
	const SECRET = "sec57-pg-sensitive-value";
	class Vault extends entityOf(
		blueprintOf((ctx) => ({
			label: ctx.string,
			secret: ctx.string,
			note: ctx.optional.string,
		})),
		{ name: "Vault", sensitive: ["secret"] },
	) {}
	const vaultTable = (name: string) =>
		pgTable(name, {
			id: text("id").primaryKey(),
			createdAt: text("createdAt").notNull(),
			updatedAt: text("updatedAt"),
			deletedAt: text("deletedAt"),
			label: text("label").notNull(),
			secret: text("secret").notNull(),
			note: text("note").notNull(),
		});
	let vaults = 0;
	/** A table the blueprint does not fully describe: `note` is `NOT NULL`, `secret` short. */
	async function vaultOver(database: PGlite) {
		const name = `vaults_${++vaults}`;
		await database.exec(
			`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, label text NOT NULL, secret text NOT NULL CHECK (length(secret) < 8), note text NOT NULL)`,
		);
		return drizzleProvider({
			db: drizzle(database),
			tables: { Vault: vaultTable(name) },
		});
	}

	it("SEC-57: a write refused by a CHECK keeps the row out of the error", async () => {
		const Vaults = repositoryOf({
			entity: Vault,
			actions: ["create"],
			provider: await vaultOver(client),
		});
		const error = await Vaults.create({
			label: "a",
			secret: SECRET,
			note: "n",
		}).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Exception);
		expect((error as Exception).name).toBe("UnexpectedError");
		expect((error as Exception).message).toContain("check constraint");
		expect(
			((error as Exception).origin.details as { code?: string }).code,
		).toBe("23514");
		const texts = textsOf(error);
		expect(texts).not.toContain(SECRET);
		expect(texts).not.toContain("Failed query");
		expect(texts).not.toContain("Failing row");
	});

	it("SEC-57: a write refused by NOT NULL keeps the row out of the error", async () => {
		const Vaults = repositoryOf({
			entity: Vault,
			actions: ["create"],
			provider: await vaultOver(client),
		});
		const error = await Vaults.create({ label: "a", secret: SECRET }).catch(
			(caught: unknown) => caught,
		);
		expect((error as Exception).name).toBe("UnexpectedError");
		expect((error as Exception).message).toContain("not-null");
		expect(textsOf(error)).not.toContain(SECRET);
	});

	it("SEC-57: a unique violation is still RepositoryUniqueViolation", async () => {
		const provider = await vaultOver(client);
		const Vaults = repositoryOf({
			entity: Vault,
			actions: ["create"],
			provider,
		});
		const made = await Vaults.create({ label: "a", secret: "s", note: "n" });
		const error = await provider
			.insert(
				{
					entity: Vault,
					name: "VaultRepository",
					unique: [],
					env: {},
				} as unknown as RepositoryContext,
				{ ...made.toJSON(), secret: "s" } as never,
			)
			.catch((caught: unknown) => caught);
		expect((error as Exception).name).toBe("RepositoryUniqueViolation");
	});

	it("SEC-57: a failure of the connection keeps the row out of the error", async () => {
		const other = new PGlite();
		const Vaults = repositoryOf({
			entity: Vault,
			actions: ["create", "findMany"],
			provider: await vaultOver(other),
		});
		await other.close();
		const write = await Vaults.create({
			label: "a",
			secret: SECRET,
			note: "n",
		}).catch((caught: unknown) => caught);
		expect(write).toBeInstanceOf(Exception);
		expect(textsOf(write)).not.toContain(SECRET);
		const read = await Vaults.findMany({ where: { secret: SECRET } }).catch(
			(caught: unknown) => caught,
		);
		expect(read).toBeInstanceOf(Exception);
		expect(textsOf(read)).not.toContain(SECRET);
	});

	it("SEC-57: a commit refused by the database keeps the row out of the error", async () => {
		const name = `vaults_${++vaults}`;
		await client.exec(
			`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, label text NOT NULL, secret text NOT NULL, note text NOT NULL, CONSTRAINT ${name}_secret UNIQUE (secret) DEFERRABLE INITIALLY DEFERRED)`,
		);
		const provider = drizzleProvider({
			db: drizzle(client),
			tables: { Vault: vaultTable(name) },
		});
		const context = {
			entity: Vault,
			name: "VaultRepository",
			unique: ["id"],
			env: {},
		} as unknown as RepositoryContext;
		const row = (id: string) => ({
			id,
			createdAt: new Date().toISOString(),
			label: "a",
			secret: SECRET,
			note: "n",
		});
		const error = await provider
			.transaction?.(async (scope) => {
				await scope.insert(context, row("v1"));
				await scope.insert(context, row("v2"));
			})
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Exception);
		expect(textsOf(error)).not.toContain(SECRET);
		// What the work of the transaction throws passes as it is.
		const own = new Error("own");
		expect(
			await provider
				.transaction?.(async () => {
					throw own;
				})
				.catch((caught: unknown) => caught),
		).toBe(own);
	});

	it("SEC-57: the log of an application never holds the row of a failed write", async () => {
		const Vaults = repositoryOf({ entity: Vault, actions: ["create"] });
		class AddVault extends useCaseOf({
			name: "AddVault",
			blueprint: blueprintOf((ctx) => ({
				label: ctx.string,
				secret: ctx.string,
			})),
			response: blueprintOf(() => ({})),
			dependencies: { vaults: Vaults },
		}) {
			override async execute({ vaults = this.dependencies.vaults } = {}) {
				await vaults.create({ ...this.input, note: "n" });
				return {};
			}
		}
		const memory = memoryLogProvider();
		const app = applicationOf({
			name: "vaults",
			entities: { Vault },
			repositories: { Vaults },
			useCases: { AddVault },
			provider: await vaultOver(client),
			log: { level: "debug", providers: [memory] },
		});
		const error = await new app.useCases.AddVault({
			label: "a",
			secret: SECRET,
		})
			.execute()
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Exception);
		expect(textsOf(error)).not.toContain(SECRET);
		const logged = JSON.stringify(memory.entries);
		expect(logged).toContain("check constraint");
		expect(logged).not.toContain(SECRET);
		expect(memory.entries.some((entry) => entry.level === "error")).toBe(true);
	});
});

describe("the index of a declared orderBy on Postgres", () => {
	class Row extends entityOf(
		blueprintOf((ctx) => ({
			team: ctx.string,
			name: ctx.optionalOf(ctx.string),
			rank: ctx.optionalOf(ctx.integer),
		})),
		{ name: "Row" },
	) {}

	/** 3000 rows over a few teams, some with missing values, and the SQL the provider sends. */
	async function setup(orderBy: "name" | "rank") {
		round += 1;
		const name = `ordered_${round}`;
		const table = drizzleTableOf(Row, {
			dialect: "postgres",
			name,
			indexes: { byTeam: { where: ["team"], orderBy } },
		});
		for (const statement of createStatementsOf(table))
			await client.exec(statement);
		await client.exec(
			`INSERT INTO "${name}" ("id", "createdAt", "updatedAt", "team", "name", "rank") SELECT '01900000-0000-7000-8000-' || lpad(i::text, 12, '0'), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', CASE WHEN i % 3 = 0 THEN 'a' ELSE 'b' END, CASE WHEN i % 7 = 0 THEN NULL ELSE 'n' || (i * 7919 % 1000) END, CASE WHEN i % 7 = 0 THEN NULL ELSE i * 7919 % 1000 END FROM generate_series(1, 3000) AS i`,
		);
		await client.exec(`ANALYZE "${name}"`);
		const sent: { query: string; params: unknown[] }[] = [];
		const provider = drizzleProvider({
			db: drizzle(client, {
				logger: { logQuery: (query, params) => sent.push({ query, params }) },
			}),
			tables: { Row: table },
		});
		const Rows = repositoryOf({
			entity: Row,
			provider,
			actions: ["findMany"],
			indexes: { byTeam: { where: ["team"], orderBy } },
		});
		return { name, sent, Rows };
	}

	/** The plan of the last statement the provider sent, with its own parameters. */
	async function planOf(sent: { query: string; params: unknown[] }[]) {
		const last = sent[sent.length - 1];
		if (!last) throw new Error("the provider sent nothing");
		const plan = await client.query<{ "QUERY PLAN": string }>(
			`EXPLAIN ${last.query}`,
			last.params,
		);
		return plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
	}

	for (const [key, direction] of [
		["name", "asc"],
		["name", "desc"],
		["rank", "asc"],
		["rank", "desc"],
	] as const) {
		it(`serves ${key} ${direction} from the index, without a full sort (#500)`, async () => {
			const { sent, Rows } = await setup(key);
			await client.exec(
				"SET enable_seqscan = off; SET enable_bitmapscan = off",
			);
			try {
				const rows = await Rows.findMany({
					where: { team: "b" },
					orderBy: [{ key, direction }],
					limit: 20,
				});
				expect(rows.length).toBe(20);
				const plan = await planOf(sent);
				expect(plan).toContain("by_team");
				expect(plan).not.toMatch(/\n\s*->\s*Sort|^Sort/);
				// Descending reads the same index backwards; its ties by id ascending
				// are put in order a group at a time, never the whole result.
				if (direction === "desc") {
					expect(plan).toContain("Index Scan Backward");
					expect(plan).toContain(`Presorted Key: ${key}`);
				} else expect(plan).not.toContain("Incremental Sort");
			} finally {
				await client.exec("RESET enable_seqscan; RESET enable_bitmapscan");
			}
		});
	}

	it("keeps the planner on the index without forcing it (#500)", async () => {
		const { sent, Rows } = await setup("name");
		await Rows.findMany({
			where: { team: "b" },
			orderBy: [{ key: "name" }],
			limit: 20,
		});
		const plan = await planOf(sent);
		expect(plan).toContain("by_team");
		expect(plan).not.toMatch(/\n\s*->\s*Sort|^Sort/);
	});

	it('puts COLLATE "C" on text columns only, and NULLS FIRST on the order (#500)', async () => {
		const sorted = createStatementsOf(
			drizzleTableOf(Row, {
				dialect: "postgres",
				name: "shape_a",
				indexes: { byTeam: { where: ["team"], orderBy: "name" } },
			}),
		)[1];
		expect(sorted).toBe(
			'CREATE INDEX "shape_a_by_team" ON "shape_a" ("team", "name" COLLATE "C" ASC NULLS FIRST, "id" COLLATE "C")',
		);
		const numeric = createStatementsOf(
			drizzleTableOf(Row, {
				dialect: "postgres",
				name: "shape_b",
				indexes: { byTeam: { where: ["team"], orderBy: "rank" } },
			}),
		)[1];
		expect(numeric).toBe(
			'CREATE INDEX "shape_b_by_team" ON "shape_b" ("team", "rank" NULLS FIRST, "id" COLLATE "C")',
		);
	});

	it("writes the id once when it is the orderBy (#500)", () => {
		const statement = createStatementsOf(
			drizzleTableOf(Row, {
				dialect: "postgres",
				name: "shape_c",
				indexes: { byTeam: { where: ["team"], orderBy: "id" } },
			}),
		)[1];
		expect(statement).toBe(
			'CREATE INDEX "shape_c_by_team" ON "shape_c" ("team", "id" COLLATE "C")',
		);
	});
});

describe("sequences in a transaction (#353)", () => {
	class Deploy extends entityOf(
		blueprintOf((ctx) => ({
			projectId: ctx.string,
			tag: ctx.string,
			number: ctx.sequence({ per: "projectId" }),
		})),
		{ name: "Deploy", unique: ["tag"] },
	) {}
	class Plain extends entityOf(
		blueprintOf((ctx) => ({ tag: ctx.string })),
		{ name: "Plain", unique: ["tag"] },
	) {}
	const setup = async () => {
		round += 1;
		const tables = {
			Deploy: drizzleTableOf(Deploy, {
				dialect: "postgres",
				name: `tx_deploy_${round}`,
			}),
			Plain: drizzleTableOf(Plain, {
				dialect: "postgres",
				name: `tx_plain_${round}`,
			}),
			afora_sequences: drizzleSequencesTable("postgres"),
		};
		await client.exec("DROP TABLE IF EXISTS afora_sequences");
		for (const table of Object.values(tables))
			for (const statement of createStatementsOf(table))
				await client.exec(statement);
		const provider = drizzleProvider({ db: drizzle(client), tables });
		const over = (scope: typeof provider | IRepositoryProvider) => ({
			deploys: repositoryOf({
				entity: Deploy,
				provider: scope,
				actions: ["create", "findMany"],
			}),
			plains: repositoryOf({
				entity: Plain,
				provider: scope,
				actions: ["create", "findMany"],
			}),
		});
		const root = over(provider);
		await root.deploys.create({ projectId: "a", tag: "dup" });
		return { provider, over, root };
	};
	const statuses = (results: readonly PromiseSettledResult<unknown>[]) =>
		results.map(({ status }) => status);

	it("a rejected create beside another undoes only itself", async () => {
		const { provider, over, root } = await setup();
		await provider.transaction?.(async (tx) => {
			const { deploys } = over(tx);
			const results = await Promise.allSettled(
				["x", "dup", "y"].map((tag) => deploys.create({ projectId: "a", tag })),
			);
			expect(statuses(results)).toEqual(["fulfilled", "rejected", "fulfilled"]);
		});
		const rows = (await root.deploys.findMany()).map(
			({ tag, number }) => `${tag}:${number}`,
		);
		expect(rows.sort()).toEqual(["dup:1", "x:2", "y:3"]);
	});

	it("a rejected create keeps what another entity wrote beside it", async () => {
		const { provider, over, root } = await setup();
		await provider.transaction?.(async (tx) => {
			const { deploys, plains } = over(tx);
			const results = await Promise.allSettled([
				plains.create({ tag: "x" }),
				deploys.create({ projectId: "a", tag: "dup" }),
				plains.create({ tag: "y" }),
			]);
			expect(statuses(results)).toEqual(["fulfilled", "rejected", "fulfilled"]);
		});
		const rows = (await root.plains.findMany()).map(({ tag }) => tag);
		expect(rows.sort()).toEqual(["x", "y"]);
	});

	it("a nested transaction beside creates neither blocks nor loses them", async () => {
		const { provider, over, root } = await setup();
		await provider.transaction?.(async (tx) => {
			const outer = over(tx);
			await Promise.all([
				tx.transaction?.(async (inner) => {
					await over(inner).deploys.create({ projectId: "a", tag: "in" });
					// The scope around it is used while the inner one is open.
					await outer.deploys.create({ projectId: "a", tag: "around" });
				}),
				outer.deploys.create({ projectId: "a", tag: "beside" }),
			]);
		});
		const numbers = (await root.deploys.findMany()).map(({ number }) => number);
		expect(numbers.sort()).toEqual([1, 2, 3, 4]);
	});

	it("a transaction that fails leaves nothing of a create still running", async () => {
		const { provider, over, root } = await setup();
		let creating: Promise<unknown> = Promise.resolve();
		const failed = provider.transaction?.(async (tx) => {
			const { deploys } = over(tx);
			creating = Promise.allSettled([
				deploys.create({ projectId: "a", tag: "x" }),
				deploys.create({ projectId: "a", tag: "y" }),
			]);
			await Promise.resolve();
			throw new Error("stop");
		});
		await expect(failed as Promise<unknown>).rejects.toThrow("stop");
		await creating;
		expect(await root.deploys.findMany()).toHaveLength(1);
		const next = await root.deploys.create({ projectId: "a", tag: "z" });
		expect(next.number).toBe(2);
	});

	it("a renamed per goes on from the column of the old key", async () => {
		round += 1;
		class Renamed extends entityOf(
			blueprintOf((ctx) => ({
				siteId: ctx.string.with({ renamedFrom: "projectId" }),
				number: ctx.sequence({ per: "siteId" }),
			})),
			{ name: "Renamed" },
		) {}
		const name = `renamed_${round}`;
		await client.exec(
			`CREATE TABLE ${name} (id text PRIMARY KEY, "siteId" text, "projectId" text, number bigint, "createdAt" text, "updatedAt" text, "deletedAt" text); INSERT INTO ${name} (id, "projectId", number, "createdAt") VALUES ('one', 'a', 6, '2026-01-01T00:00:00.000Z'); DROP TABLE IF EXISTS afora_sequences; CREATE TABLE afora_sequences (counter text PRIMARY KEY, value bigint NOT NULL)`,
		);
		const provider = drizzleProvider({
			db: drizzle(client),
			tables: {
				Renamed: pgTable(name, {
					id: text("id").primaryKey(),
					siteId: text("siteId"),
					projectId: text("projectId"),
					number: bigint("number", { mode: "number" }),
					createdAt: text("createdAt"),
					updatedAt: text("updatedAt"),
					deletedAt: text("deletedAt"),
				}),
			},
		});
		const made = await repositoryOf({
			entity: Renamed,
			provider,
			actions: ["create"],
		}).create({ siteId: "a" });
		expect(made.number).toBe(7);
	});
});
