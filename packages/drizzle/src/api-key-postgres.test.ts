import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * Transactions that wait for each other need a server: these cases run when
 * `AFORA_POSTGRES_URL` names one, in a schema of their own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_api_key_test_${process.pid}`;

class UsedKey extends entityOf(
	blueprintOf((ctx) => ({ uses: ctx.string })),
	{
		name: "UsedKey",
		versioned: true,
		change: ["uses"],
		plugins: (ctx) => [ctx.apiKey],
	},
) {}

describe.skipIf(url === undefined)("API keys on a Postgres server", () => {
	let client: SQL;
	let provider: ReturnType<typeof drizzleProvider>;

	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 8, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await client.unsafe(
			`CREATE TABLE ${schema}.used_key (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, version integer, uses text, digest text, prefix text, scopes jsonb, "createdBy" text, "expiresAt" text, "revokedAt" text)`,
		);
		provider = drizzleProvider({
			db: drizzle({ client }),
			tables: { UsedKey: drizzleTableOf(UsedKey, { dialect: "postgres" }) },
		});
	});
	afterAll(async () => {
		await client?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client?.close();
	});

	it("SEC-87: in a transaction, the row is held and the second try is the last", async () => {
		const Keys = repositoryOf({
			entity: UsedKey,
			provider,
			actions: ["create", "findById", "update", "patch"],
		});
		const locks: unknown[] = [];
		/** Says which reads of the transaction hold the row. */
		const watched: IRepositoryProvider = {
			...provider,
			transaction: (run) =>
				(provider.transaction as NonNullable<typeof provider.transaction>)(
					(inner) =>
						run({
							...inner,
							findOne: async (context, query) => {
								const found = await inner.findOne(context, query);
								locks.push(query?.lock === true);
								// Another call writes between this read and the next write.
								if (locks.length === 1) {
									await Keys.patch(String(found?.id), { uses: "1" });
								}
								return found;
							},
						}),
				),
		};
		const Watched = repositoryOf({
			entity: UsedKey,
			provider: watched,
			actions: ["create", "findById", "update"],
		});
		const Own = commandOf({
			name: "Own",
			transaction: true,
			useCases: (ctx) => ({
				create: ctx.apiKeyCreate(Watched, {
					access: { scopes: [] },
					scopes: ["posts:read"],
				}),
				revoke: ctx.apiKeyRevoke(Watched, { access: { scopes: [] } }),
			}),
		});
		const [create, revoke] = outputOf({
			name: "Api",
			commands: [Own],
		}).operations;
		const principal = { subject: "ana", scopes: ["posts:read"] };
		const made = (await create?.invoke(
			{ uses: "0", scopes: ["posts:read"] },
			{ principal },
		)) as { item: { id: string } };
		const { id } = made.item;
		await revoke?.invoke({ id }, { principal });
		expect(locks).toEqual([false, true]);
		const row = await Keys.findById(id);
		expect(row?.uses).toBe("1");
		expect(row?.isRevoked).toBe(true);
	});
});
