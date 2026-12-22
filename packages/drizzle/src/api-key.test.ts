import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	Serial,
} from "@afora/core";
import { apiKeysOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import {
	customType,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	uuid,
} from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// The keys of an API (#642) are read by their id, by a repository of every
// tenant, and rest on the version the store checks.

class TeamKey extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, teamId: ctx.string })),
	{
		name: "TeamKey",
		versioned: true,
		change: ["name"],
		plugins: (ctx) => [ctx.apiKey],
	},
) {}

type Provider = ReturnType<typeof drizzleProvider>;

/** An application whose keys are in `base`; `between.first` runs right before the next update of a key. */
async function build(base: Provider) {
	const between: { first?: (() => Promise<unknown>) | undefined } = {};
	const provider = {
		...base,
		update: async (...args: Parameters<Provider["update"]>) => {
			const { first } = between;
			between.first = undefined;
			await first?.();
			return base.update(...args);
		},
	} as Provider;
	const TeamKeys = repositoryOf({
		entity: TeamKey,
		actions: ["create", "findById", "update"],
		scope: { key: "teamId", context: "teamId" },
	});
	const AllKeys = repositoryOf({
		entity: TeamKey,
		actions: ["findById"],
	});
	const Team = commandOf({
		name: "Team",
		useCases: (ctx) => ({
			create: ctx.apiKeyCreate(TeamKeys, {
				access: { scopes: ["posts:read"], tenant: { context: "teamId" } },
				scopes: ["posts:read", "posts:write"],
				maxLife: { days: 1 },
			}),
			revoke: ctx.apiKeyRevoke(TeamKeys),
			rename: ctx.update(TeamKeys, { name: "RenameTeamKey" }),
		}),
	});
	const clock = manualClock("2027-01-01T09:00:00Z");
	const App = applicationOf({
		name: "key-store",
		provider,
		entities: { TeamKey },
		repositories: { TeamKeys, AllKeys },
		commands: { Team },
		outputs: { Api: outputOf({ name: "Api", commands: [Team] }) },
		runtime: { clock },
	});
	const keys = apiKeysOf({
		repository: App.repositories.AllKeys,
		tenant: "teamId",
	});
	const read = (key: string) =>
		keys.verify(key).catch((error: Error) => error.name);
	const run = (id: string, input: object, teamId: string) => {
		const operation = App.outputs.Api.operations.find(
			(entry) => entry.id === `Team.${id}`,
		);
		return operation?.invoke(input, {
			context: { teamId },
			principal: {
				subject: "ana",
				scopes: [],
				tenants: { [teamId]: ["posts:read", "posts:write"] },
			},
		}) as Promise<{ item: { id: string; revokedAt?: string }; key: string }>;
	};
	const scopes = ["posts:write", "posts:read"];
	const made = await run("create", { name: "ci", scopes }, "a");
	return { between, clock, read, run, made, scopes };
}

const REFUSED = "Unauthenticated";

async function readsInItsTenant(provider: Provider) {
	const { read, made, scopes, clock } = await build(provider);
	expect(await read(made.key)).toEqual({
		subject: `apiKey:TeamKey:${made.item.id}`,
		scopes: [],
		tenants: { a: scopes },
		claims: { teamId: "a" },
	});
	expect(await read(`key_${"a".repeat(43)}_${made.item.id}`)).toBe(REFUSED);
	clock.advance({ days: 1 });
	expect(await read(made.key)).toBe(REFUSED);
}

async function revokedAtOnce(provider: Provider) {
	const { read, run, made, between } = await build(provider);
	const { id } = made.item;
	const other = await run("revoke", { id }, "b").catch(
		(error: Error) => error.name,
	);
	expect(other).toBe("UseCaseEntityNotFound");
	// A write between the read and the write of the revocation.
	between.first = () => run("rename", { id, name: "renamed" }, "a");
	expect((await run("revoke", { id }, "a")).item).toMatchObject({
		name: "renamed",
		revokedAt: "2027-01-01T09:00:00.000Z",
	});
	expect(await read(made.key)).toBe(REFUSED);
}

async function staysRevoked(provider: Provider) {
	const { read, run, made, between } = await build(provider);
	const { id } = made.item;
	between.first = () => run("revoke", { id }, "a");
	const written = await run("rename", { id, name: "late" }, "a").catch(
		(error: Error) => error.name,
	);
	expect(written).toBe("RepositoryConcurrencyConflict");
	expect(await read(made.key)).toBe(REFUSED);
}

const cases = {
	"a key is read, with its scopes in its tenant": readsInItsTenant,
	"a key is revoked over a write that came first": revokedAtOnce,
	"a write that read the key before does not give it back": staysRevoked,
};

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const columnsOf = (list: string) =>
	`id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer, name text NOT NULL, "teamId" text NOT NULL, digest text NOT NULL, prefix text NOT NULL, scopes ${list} NOT NULL, "createdBy" text NOT NULL, "expiresAt" text, "revokedAt" text`;

const stores = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(`CREATE TABLE team_key (${columnsOf("text")})`);
		return drizzleSqlite(sqlite);
	},
	postgres: async () => {
		const client = new PGlite();
		clients.push(client);
		await client.exec(`CREATE TABLE team_key (${columnsOf("jsonb")})`);
		return drizzlePglite(client);
	},
} satisfies Record<string, () => Promise<unknown>>;

test("an id a uuid column cannot hold is refused before Postgres reads it (#642)", async () => {
	const client = new PGlite();
	clients.push(client);
	await client.exec(
		`CREATE TABLE team_key (${columnsOf("jsonb").replace("id text", "id uuid")})`,
	);
	// A table written by hand, whose id is a uuid.
	const written = pgTable("team_key", {
		id: uuid("id").primaryKey(),
		createdAt: text("createdAt").notNull(),
		updatedAt: text("updatedAt"),
		deletedAt: text("deletedAt"),
		version: integer("version"),
		name: text("name").notNull(),
		teamId: text("teamId").notNull(),
		digest: text("digest").notNull(),
		prefix: text("prefix").notNull(),
		scopes: jsonb("scopes").notNull(),
		createdBy: text("createdBy").notNull(),
		expiresAt: text("expiresAt"),
		revokedAt: text("revokedAt"),
	});
	const { made, read } = await build(
		drizzleProvider({
			db: drizzlePglite(client) as unknown as DrizzleProviderOptions["db"],
			tables: { TeamKey: written },
		}),
	);
	expect(await read(made.key)).toMatchObject({ claims: { teamId: "a" } });
	for (const id of ["~00", "nobody", "7"]) {
		expect(await read(`key_${"a".repeat(43)}_${id}`)).toBe(REFUSED);
	}
});

test("a number an integer column cannot hold finds no row, and a server that fails is still told (#642)", async () => {
	class SerialKey extends entityOf(
		blueprintOf((ctx) => ({ teamId: ctx.string })),
		{
			name: "SerialKey",
			versioned: true,
			id: Serial,
			plugins: (ctx) => [ctx.apiKey],
		},
	) {}
	const client = new PGlite();
	const columns = columnsOf("jsonb").replace("id text", "id serial");
	await client.exec(`CREATE TABLE serial_key (${columns})`);
	const Keys = repositoryOf({
		entity: SerialKey,
		actions: ["findById", "findMany"],
		provider: drizzleProvider({
			db: drizzlePglite(client) as unknown as DrizzleProviderOptions["db"],
			tables: {
				SerialKey: pgTable("serial_key", {
					id: serial("id").primaryKey(),
					teamId: text("teamId"),
					digest: text("digest"),
					prefix: text("prefix"),
					scopes: jsonb("scopes"),
					createdBy: text("createdBy"),
					expiresAt: text("expiresAt"),
					revokedAt: text("revokedAt"),
					version: integer("version"),
					createdAt: text("createdAt"),
					updatedAt: text("updatedAt"),
					deletedAt: text("deletedAt"),
				}),
			},
		}),
	});
	const keys = apiKeysOf({ repository: Keys, tenant: "teamId" });
	const read = (id: number) =>
		keys
			.verify(`key_${"a".repeat(43)}_${id}`)
			.catch((error: Error) => error.name);
	for (const id of [1, 2 ** 31 - 1, 2 ** 31, -(2 ** 31) - 1, 2 ** 53 - 1]) {
		expect([id, await read(id)]).toEqual([id, REFUSED]);
	}
	const found = await Keys.findMany({ where: { id: { in: [1, 2 ** 31] } } });
	expect(found).toEqual([]);
	await client.close();
	expect(await read(1)).not.toBe(REFUSED);
});

test("a column with a mapping of its own is compared by what it stores (#642)", async () => {
	const seconds = customType<{ data: number; driverData: number }>({
		dataType: () => "integer",
		toDriver: (value) => value / 1000,
		fromDriver: (value) => value * 1000,
	});
	class Visit extends entityOf(
		blueprintOf((ctx) => ({ at: ctx.integer })),
		{ name: "Visit" },
	) {}
	const client = new PGlite();
	await client.exec(
		'CREATE TABLE visit (id text PRIMARY KEY, at integer, "createdAt" text, "updatedAt" text, "deletedAt" text)',
	);
	const Visits = repositoryOf({
		entity: Visit,
		actions: ["create", "findMany"],
		provider: drizzleProvider({
			db: drizzlePglite(client) as unknown as DrizzleProviderOptions["db"],
			tables: {
				Visit: pgTable("visit", {
					id: text("id").primaryKey(),
					at: seconds("at"),
					createdAt: text("createdAt"),
					updatedAt: text("updatedAt"),
					deletedAt: text("deletedAt"),
				}),
			},
		}),
	});
	const at = 1_766_444_400_000;
	await Visits.create({ at });
	expect(await Visits.findMany({ where: { at } })).toHaveLength(1);
	expect(await Visits.findMany({ where: { at: { in: [at] } } })).toHaveLength(
		1,
	);
	await client.close();
});

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`API keys on ${dialect}`, () => {
		for (const [name, run] of Object.entries(cases)) {
			test(`${name} (#642)`, async () => {
				const db = (await stores[dialect]()) as DrizzleProviderOptions["db"];
				await run(
					drizzleProvider({
						db,
						tables: { TeamKey: drizzleTableOf(TeamKey, { dialect }) },
					}),
				);
			});
		}
	});
}
