import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * PGlite holds one connection, so what two of them do at once needs a server:
 * these cases run when `AFORA_POSTGRES_URL` names one, in a schema of their
 * own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_patch_test_${process.pid}`;

class Job extends entityOf(
	blueprintOf((ctx) => ({
		status: ctx.string,
		worker: ctx.optional.integer,
		note: ctx.optional.string,
	})),
	{ name: "Job", versioned: true, change: ["status", "worker", "note"] },
) {}

describe.skipIf(url === undefined)("patch on a Postgres server", () => {
	const clients: SQL[] = [];
	const tables = { Job: drizzleTableOf(Job, { dialect: "postgres" }) };

	beforeAll(async () => {
		for (let made = 0; made < 2; made += 1) {
			clients.push(
				new SQL(
					url as string,
					{ max: 4, connection: { search_path: schema } } as never,
				),
			);
		}
		await clients[0]?.unsafe(`CREATE SCHEMA ${schema}`);
		await clients[0]?.unsafe(
			`CREATE TABLE ${schema}.job (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer, status text NOT NULL, worker integer, note text)`,
		);
	});

	afterAll(async () => {
		await clients[0]?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		for (const client of clients) await client.close();
	});

	const sides = () =>
		clients.map((client) =>
			repositoryOf({
				entity: Job,
				actions: ["create", "patch", "findById"],
				provider: drizzleProvider({ db: drizzle({ client }), tables }),
			}),
		) as [Jobs, Jobs];
	type Jobs = ReturnType<typeof jobsOf>;
	const jobsOf = () =>
		repositoryOf({ entity: Job, actions: ["create", "patch", "findById"] });

	it("of N calls on two pools, one takes a queued row (#608)", async () => {
		const [one, two] = sides();
		for (let round = 0; round < 10; round += 1) {
			const { id } = await one.create({ status: "queued" });
			const given = await Promise.all(
				Array.from({ length: 16 }, (_, worker) =>
					(worker % 2 ? one : two).patch(
						id,
						{ status: "running", worker },
						{ where: { status: "queued" } },
					),
				),
			);
			const won = given.filter((job) => job !== undefined);
			expect(won).toHaveLength(1);
			const stored = await one.findById(id);
			expect(stored?.worker).toBe(won[0]?.worker);
			expect(stored?.version).toBe(2);
		}
	});

	it("patches of different keys on two pools keep both (#608)", async () => {
		const [one, two] = sides();
		const { id } = await one.create({ status: "queued" });
		await Promise.all([
			one.patch(id, { worker: 7 }),
			two.patch(id, { note: "seen" }),
			two.patch(id, { status: "done" }),
		]);
		const stored = await one.findById(id);
		expect([stored?.worker, stored?.note, stored?.status]).toEqual([
			7,
			"seen",
			"done",
		]);
		expect(stored?.version).toBe(4);
	});
});
