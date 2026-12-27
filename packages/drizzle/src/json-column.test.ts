import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	OwnerId,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "@afora/core/adapters";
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
	'CREATE TABLE asset (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, "ownerId" jsonb NOT NULL, note jsonb, uses integer NOT NULL)';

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
		"patch",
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
			expect((await Assets.patch(id, { uses: 2 }))?.note).toEqual(value);
			await Assets.update(found.change.uses(3));
			expect((await Assets.findById(id))?.note).toEqual(value);
		}
	});

	it("keeps the id of an owner, and counts by it", async () => {
		const { provider } = open();
		const Assets = repositoryOf({
			entity: Asset,
			provider,
			actions: [...ACTIONS],
		});
		const context = {
			name: "Asset",
			entity: Asset,
			unique: ["id"],
			environment: {},
		} as unknown as RepositoryContext;
		for (const ownerId of TEXTS) {
			await Assets.create(new Asset({ ownerId, uses: 0 }));
			const where = { ownerId };
			expect((await Assets.findMany({ where }))[0]?.ownerId).toBe(ownerId);
			expect(
				await provider.findMany(context, {
					where: { ownerId: { in: [ownerId] } },
					group: { key: "ownerId", count: true },
				} as never),
			).toEqual([{ group: ownerId, count: 1 }]);
		}
	});

	it("a tenant whose id looks like JSON writes its own rows", async () => {
		const Assets = repositoryOf({
			entity: Asset,
			provider: open().provider,
			scope: { key: "ownerId", context: "tenant" },
			actions: ["create", "update", "increment", "delete", "findById"],
		});
		class Work extends useCaseOf({
			name: "Work",
			blueprint: blueprintOf(() => ({})),
			context: blueprintOf((ctx) => ({ tenant: ctx.string })),
			response: blueprintOf((ctx) => ({ uses: ctx.integer })),
			dependencies: { assets: Assets },
		}) {
			override async execute({ assets } = this.dependencies) {
				const made = await assets.create(
					new Asset({ ownerId: this.context.tenant, uses: 0 }),
				);
				await assets.update(made.change.uses(1));
				const { uses } = await assets.increment(made.id, { uses: 1 });
				await assets.delete((await assets.findById(made.id)) as Asset);
				return { uses };
			}
		}
		const Works = commandOf({ name: "Works", useCases: { work: Work } });
		for (const tenant of TEXTS)
			expect(await Works.run("work", {}, { context: { tenant } })).toEqual({
				uses: 2,
			});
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
			["'null'", undefined],
			["NULL", undefined],
		] as const) {
			await run(`UPDATE asset SET note = ${stored} WHERE id = '${id}'`);
			expect((await Assets.findById(id))?.note).toEqual(read as never);
		}
	});
}

const tables = { Asset: drizzleTableOf(Asset, { dialect: "postgres" }) };

describe("JSON columns on SQLite", () => {
	const db = new Database(":memory:");
	db.exec(CREATE);
	const provider = drizzleProvider({
		db: drizzleSqlite(db),
		tables: { Asset: drizzleTableOf(Asset, { dialect: "sqlite" }) },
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
