import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, OwnerId, repositoryOf } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as drizzleBun } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

class Asset extends entityOf(
	blueprintOf((ctx) => ({
		ownerId: OwnerId,
		note: ctx.optionalOf(ctx.json),
		uses: ctx.integer,
	})),
	{ name: "Asset", change: ["uses"] },
) {}

class RequiredJson extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		data: ctx.json,
	})),
	{ name: "RequiredJson" },
) {}

/** Texts that are JSON by themselves. */
const TEXTS = [
	"7",
	"1e3",
	"true",
	"null",
	"123456789012345678901",
	'{"a":1}',
	'"quoted"',
];
const VALUES = [
	...TEXTS,
	"plain",
	7,
	false,
	{ deep: ["7", null, { n: "1e3" }] },
];

const CREATE =
	'CREATE TABLE asset (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, "ownerId" jsonb NOT NULL, note jsonb, uses integer NOT NULL); CREATE TABLE required_json (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, title text NOT NULL, data jsonb NOT NULL)';

/** The cases of a driver, over the table made by `CREATE`. */
function cases(
	open: () => {
		provider: IRepositoryProvider;
		run: (query: string) => Promise<unknown>;
	},
) {
	const ACTIONS = [
		"create",
		"findById",
		"findMany",
		"update",
		"increment",
	] as const;

	it("reads a JSON column as it was written, by every read", async () => {
		const Assets = repositoryOf({
			entity: Asset,
			provider: open().provider,
			actions: [...ACTIONS],
		});
		for (const value of VALUES) {
			const { id } = await Assets.create(
				new Asset({ ownerId: "me", note: value, uses: 0 }),
			);
			const found = (await Assets.findById(id)) as Asset;
			expect(found.note).toEqual(value);
			const [listed] = await Assets.findMany({ where: { id } });
			expect(listed?.note).toEqual(value);
			expect((await Assets.increment(id, { uses: 1 })).note).toEqual(value);
			await Assets.update(found.change.uses(3));
			expect((await Assets.findById(id))?.note).toEqual(value);
		}
	});

	it("keeps the id of an owner, and finds by it", async () => {
		const { provider } = open();
		const Assets = repositoryOf({
			entity: Asset,
			provider,
			actions: [...ACTIONS],
		});
		for (const ownerId of TEXTS) {
			await Assets.create(new Asset({ ownerId, uses: 0 }));
			const where = { ownerId };
			expect((await Assets.findMany({ where }))[0]?.ownerId).toBe(ownerId);
		}
	});

	it("reads what another client stored", async () => {
		const { provider, run } = open();
		const Assets = repositoryOf({
			entity: Asset,
			provider,
			actions: [...ACTIONS],
		});
		const { id } = await Assets.create(new Asset({ ownerId: "me", uses: 0 }));
		for (const [stored, read] of [
			[`'{"a": ["7"]}'`, { a: ["7"] }],
			[`'"plain"'`, "plain"],
			["'7'", 7],
			["'null'", null],
			["NULL", undefined],
		] as const) {
			await run(`UPDATE asset SET note = ${stored} WHERE id = '${id}'`);
			expect((await Assets.findById(id))?.note).toEqual(read as never);
		}
	});

	it("stores null in a required ctx.json key and tells null from missing in an optional one", async () => {
		const { provider } = open();
		const Assets = repositoryOf({
			entity: Asset,
			provider,
			actions: [...ACTIONS],
		});
		const created = await Assets.create(
			new Asset({ ownerId: "me", note: null, uses: 0 }),
		);
		expect(created.note).toBeNull();
		expect((await Assets.findById(created.id))?.note).toBeNull();
		const absent = await Assets.create(new Asset({ ownerId: "me", uses: 0 }));
		expect(absent.note).toBeUndefined();
		expect((await Assets.findById(absent.id))?.note).toBeUndefined();

		const Docs = repositoryOf({
			entity: RequiredJson,
			provider,
			actions: ["create", "findById", "update"],
		});
		const doc = await Docs.create(
			new RequiredJson({ title: "a", data: null }),
		);
		expect(doc.data).toBeNull();
		expect((await Docs.findById(doc.id))?.data).toBeNull();
	});
}

const tables = {
	Asset: drizzleTableOf(Asset, { dialect: "postgres" }),
	RequiredJson: drizzleTableOf(RequiredJson, { dialect: "postgres" }),
};

describe("JSON columns on SQLite", () => {
	const db = new Database(":memory:");
	db.exec(CREATE);
	const provider = drizzleProvider({
		db: drizzleSqlite(db),
		tables: {
			Asset: drizzleTableOf(Asset, { dialect: "sqlite" }),
			RequiredJson: drizzleTableOf(RequiredJson, { dialect: "sqlite" }),
		},
	});
	cases(() => ({ provider, run: async (query) => db.exec(query) }));
});

describe("JSON columns on PGlite", () => {
	const client = new PGlite();
	beforeAll(async () => {
		await client.exec(CREATE);
	});
	// Without it the WASM runtime ends the process with a nonzero exit code.
	afterAll(() => client.close());
	const provider = drizzleProvider({ db: drizzle(client), tables });
	cases(() => ({ provider, run: (query) => client.exec(query) }));
});

/** Bun SQL needs a server: `AFORA_POSTGRES_URL` names one. */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_json_test_${process.pid}`;

describe.skipIf(url === undefined)("JSON columns on Bun SQL", () => {
	let client: SQL;
	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 1, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await client.unsafe(CREATE);
	});
	afterAll(async () => {
		await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client.close();
	});
	cases(() => ({
		provider: drizzleProvider({ db: drizzleBun({ client }), tables }),
		run: async (query) => client.unsafe(query),
	}));
});
