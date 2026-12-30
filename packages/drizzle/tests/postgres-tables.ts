/** The tables of `providerContract` on Postgres, for PGlite and a real server. */
import {
	bigint,
	boolean,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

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

/** Creates fresh tables, named by `round`, and gives them. */
export async function freshTables(
	round: number,
	exec: (statements: string) => Promise<unknown>,
) {
	const names = {
		Accounts: `accounts_${round}`,
		One: `one_${round}`,
		Two: `two_${round}`,
	};
	for (const table of Object.values(names)) {
		await exec(
			`CREATE TABLE ${table} (id text PRIMARY KEY, email text UNIQUE, name text, name_folded text, age integer, active boolean, address jsonb, tags jsonb, "group" integer, n integer, visits integer, version integer, "deletedAt" text, "expiresAt" text, schema_version integer)`,
		);
	}
	const serials = `serials_${round}`;
	await exec(
		`CREATE TABLE ${serials} (id serial PRIMARY KEY, email text UNIQUE, name text)`,
	);
	const localized = `localized_accounts_${round}`;
	await exec(
		`CREATE TABLE ${localized} (id text PRIMARY KEY, "group" integer, title jsonb, rank jsonb)`,
	);
	const scoped = `scoped_accounts_${round}`;
	await exec(
		`CREATE TABLE ${scoped} (id text PRIMARY KEY, "tenantId" text, email text, name text, visits integer, version integer, "deletedAt" text, "expiresAt" text)`,
	);
	await exec(
		`CREATE UNIQUE INDEX ${scoped}_tenant_email ON ${scoped} ("tenantId", email)`,
	);
	const numbered = `numbered_accounts_${round}`;
	await exec(
		`CREATE TABLE ${numbered} (id text PRIMARY KEY, "tenantId" text, "parentId" text, name text, number bigint, "deletedAt" text); CREATE TABLE IF NOT EXISTS afora_sequences (counter text PRIMARY KEY, value bigint NOT NULL)`,
	);
	return {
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
