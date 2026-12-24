import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * PGlite holds one connection, so what two of them do at once needs a server:
 * these cases run when `AFORA_POSTGRES_URL` names one, in a schema of their
 * own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_increment_test_${process.pid}`;
const CALLS = 8;
const ROUNDS = 12;

class Meter extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string, total: ctx.integer })),
	{ name: "Meter", unique: ["code"], change: ["total"] },
) {}

describe.skipIf(url === undefined)("increment on a Postgres server", () => {
	const client = new SQL(url ?? "postgres://localhost", {
		max: CALLS,
		connection: { search_path: schema },
	} as never);
	const tables = { Meter: drizzleTableOf(Meter, { dialect: "postgres" }) };
	const provider = drizzleProvider({
		db: drizzle({ client }),
		tables,
		migrations: "apply",
		createTables: true,
	});
	const Meters = repositoryOf({
		entity: Meter,
		provider,
		actions: ["create", "increment", "findById", "findMany"],
	});

	beforeAll(async () => {
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await applicationOf({
			name: "increment",
			entities: { Meter },
			repositories: { Meters },
		}).migrate({ mode: "apply" });
	});
	afterAll(async () => {
		await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client.close();
	});

	const idOf = (code: string) => new Meter({ code, total: 0 }).id;

	test("calls that create the same row at once are all counted, with another unique key (#691)", async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const code = `round-${round}`;
			const id = idOf(code);
			await Promise.all(
				Array.from({ length: CALLS }, () =>
					Meters.increment(id, { total: 1 }, { create: { code, total: 0 } }),
				),
			);
			expect((await Meters.findById(id))?.total).toBe(CALLS);
		}
	});

	test("and so are those of transactions (#691)", async () => {
		class Count extends useCaseOf({
			name: "Count",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string, code: ctx.string })),
			response: blueprintOf(() => ({})),
			dependencies: { meters: Meters },
		}) {
			override async execute({ meters } = this.dependencies) {
				const { id, code } = this.input;
				await meters.increment(
					id,
					{ total: 1 },
					{ create: { code, total: 0 } },
				);
				return {};
			}
		}
		const Counting = commandOf({
			name: "Counting",
			useCases: { count: Count },
			transaction: true,
		});
		for (let round = 0; round < ROUNDS; round += 1) {
			const code = `transaction-${round}`;
			const id = idOf(code);
			await Promise.all(
				Array.from({ length: CALLS }, () =>
					Counting.run("count", { id, code }),
				),
			);
			expect((await Meters.findById(id))?.total).toBe(CALLS);
		}
	});

	test("a row that exists takes one statement (#691)", async () => {
		const sent: string[] = [];
		const Logged = repositoryOf({
			entity: Meter,
			actions: ["increment"],
			provider: drizzleProvider({
				db: drizzle({
					client,
					logger: { logQuery: (query) => sent.push(query) },
				}),
				tables,
			}),
		});
		const id = idOf("hot");
		const create = { code: "hot", total: 0 };
		await Logged.increment(id, { total: 1 }, { create });
		expect(sent.map((query) => query.split(" ")[0])).toEqual([
			"update",
			"insert",
		]);
		sent.length = 0;
		const stored = await Logged.increment(id, { total: 1 }, { create });
		expect(stored.total).toBe(2);
		expect(sent.map((query) => query.split(" ")[0])).toEqual(["update"]);
	});

	test("on a deferrable unique constraint only a row that exists is counted (#691)", async () => {
		await client.unsafe(
			"ALTER TABLE meter ADD CONSTRAINT late UNIQUE (code) DEFERRABLE",
		);
		try {
			const { id } = await Meters.create({ code: "late", total: 0 });
			const create = { code: "late", total: 0 };
			await Meters.increment(id, { total: 1 }, { create });
			expect((await Meters.findById(id))?.total).toBe(1);
			const other = Meters.increment(
				idOf("later"),
				{ total: 1 },
				{ create: { code: "later", total: 0 } },
			);
			expect(other).rejects.toThrow("deferrable");
			await other.catch(() => {});
		} finally {
			await client.unsafe("ALTER TABLE meter DROP CONSTRAINT late");
		}
	});

	test("a unique value that another row holds is still refused (#691)", async () => {
		await Meters.create({ code: "taken", total: 5 });
		const call = Meters.increment(
			idOf("other"),
			{ total: 1 },
			{ create: { code: "taken", total: 0 } },
		);
		expect(call).rejects.toMatchObject({
			name: "RepositoryUniqueViolation",
			details: { key: "code" },
		});
		await call.catch(() => {});
		const stored = await Meters.findMany({ where: { code: "taken" } });
		expect(stored.map(({ total }) => total)).toEqual([5]);
	});
});
