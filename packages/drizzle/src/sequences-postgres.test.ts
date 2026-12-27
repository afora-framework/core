import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { bigint, pgTable, text } from "drizzle-orm/pg-core";
import {
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

/**
 * PGlite holds one connection, so what two of them do at once needs a server:
 * these cases run when `AFORA_POSTGRES_URL` names one, in a schema of their
 * own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_sequences_test_${process.pid}`;

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
	})),
	{ name: "Deploy" },
) {}

describe.skipIf(url === undefined)("sequences on a Postgres server", () => {
	const connect = () =>
		new SQL(
			url as string,
			{
				max: 4,
				connection: { search_path: schema },
			} as never,
		);
	const clients: SQL[] = [];
	const tables = {
		Deploy: drizzleTableOf(Deploy, { dialect: "postgres" }),
		afora_sequences: drizzleSequencesTable("postgres"),
	};

	beforeAll(async () => {
		clients.push(connect(), connect());
		const [client] = clients as [SQL];
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await client.unsafe(
			`CREATE TABLE ${schema}.deploy (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, "projectId" text NOT NULL, number bigint)`,
		);
		await client.unsafe(
			`CREATE TABLE ${schema}.afora_sequences (counter text PRIMARY KEY, value bigint NOT NULL)`,
		);
	});

	afterAll(async () => {
		await clients[0]?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		for (const client of clients) await client.close();
	});

	const deploysOf = (client: SQL | undefined) => {
		const provider = drizzleProvider({
			db: drizzle({ client: client as SQL }),
			tables,
		});
		return {
			provider,
			Deploys: repositoryOf({ entity: Deploy, provider, actions: ["create"] }),
		};
	};

	it("two pools never give the same number, from the first one (#353)", async () => {
		const sides = clients.map(deploysOf);
		const made = await Promise.all(
			Array.from({ length: 60 }, (_, index) =>
				sides[index % 2]?.Deploys.create({
					projectId: index % 3 === 0 ? "b" : "a",
				}),
			),
		);
		for (const [project, length] of [
			["a", 40],
			["b", 20],
		] as const) {
			expect(
				made
					.filter((item) => item?.projectId === project)
					.map((item) => Number(item?.number))
					.sort((a, b) => a - b),
			).toEqual(Array.from({ length }, (_, index) => index + 1));
		}
	});

	it("a create waits for a transaction of the same counter, which leaves no gap when rolled back (#353)", async () => {
		const [one, two] = clients.map(deploysOf);
		const context = {
			entity: Deploy,
			name: "DeployRepository",
			unique: ["id"],
			sequences: { number: { per: "projectId" } },
			env: {},
		} as never;
		let waiting: Promise<{ number?: number | undefined }> | undefined;
		await one?.provider
			.transaction?.(async (child) => {
				expect(
					await child.insert(context, {
						id: "lost",
						createdAt: "2026-01-01T00:00:00.000Z",
						projectId: "c",
					}),
				).toMatchObject({ sequences: { number: 1 } });
				waiting = two?.Deploys.create({ projectId: "c" });
				await Bun.sleep(100);
				throw new Error("rolled back");
			})
			.catch(() => {});
		expect((await waiting)?.number).toBe(1);
	});
});

// The columns a counter needs, as a project may declare them by hand.
it("a table of counters declared by hand has the same columns (#353)", () => {
	const own = pgTable("afora_sequences", {
		counter: text("counter").primaryKey(),
		value: bigint("value", { mode: "number" }).notNull(),
	});
	const exported = drizzleSequencesTable("postgres");
	for (const key of ["counter", "value"] as const) {
		expect(exported[key].getSQLType()).toBe(own[key].getSQLType());
	}
});
