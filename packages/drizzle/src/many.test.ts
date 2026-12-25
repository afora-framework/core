import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryIncrement,
	inMemoryProvider,
	RepositoryLimitExceeded,
	repositoryOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as pglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from ".";
import { createStatementsOf, type DdlDialect } from "./create-table";

/*
 * `patchMany`, `incrementMany` and `deleteMany` leave SQLite and Postgres as
 * they leave memory (#664): on PGlite, and on a Postgres server when
 * `AFORA_POSTGRES_URL` names one, which also runs them at once.
 */

setDefaultTimeout(60_000);

class Task extends entityOf(
	blueprintOf((ctx) => ({
		list: ctx.string,
		status: ctx.string,
		title: ctx.optional.string,
		tries: ctx.optional.integer,
		left: ctx.optional.integer.with({ min: 0, max: 9 }),
		cost: ctx.optional.number,
		until: ctx.optional.dateTime,
	})),
	{
		name: "Task",
		change: ["status", "title", "tries", "cost", "list", "left"],
		versioned: true,
		expires: { at: "until" },
	},
) {}

type Db = DrizzleProviderOptions["db"];
interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: Db;
	run(statement: string): Promise<void>;
}

const client = new PGlite();
const closing: (() => Promise<unknown>)[] = [() => client.close()];
afterAll(async () => {
	for (const close of closing) await close();
});
const stores: Record<string, () => Promise<Store>> = {
	sqlite: async () => {
		const db = new Database(":memory:");
		return {
			dialect: "sqlite",
			db: sqlite(db),
			run: async (statement) => void db.run(statement),
		};
	},
	pglite: async () => {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		return {
			dialect: "postgres",
			db: pglite(client),
			run: async (statement) => void (await client.exec(statement)),
		};
	},
};
const SERVER = "a Postgres server";
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	const schema = `afora_many_test_${process.pid}`;
	const pool = new SQL(url, {
		max: 12,
		connection: { search_path: schema },
	} as never);
	closing.push(async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.close();
	});
	stores[SERVER] = async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.unsafe(`CREATE SCHEMA ${schema}`);
		return {
			dialect: "postgres",
			db: server({ client: pool }),
			run: async (statement) => void (await pool.unsafe(statement)),
		};
	};
}

const tasksOf = (provider: IRepositoryProvider, deletion: "hard" | "soft") =>
	repositoryOf({
		entity: Task,
		provider,
		deletion,
		text: ["title"],
		actions: [
			"create",
			"findMany",
			"count",
			"patchMany",
			"incrementMany",
			"deleteMany",
		],
	});

function randomOf(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}

for (const [label, open] of Object.entries(stores)) {
	describe(`writes over many rows on ${label}`, () => {
		const ready = async (deletion: "hard" | "soft" = "soft") => {
			const store = await open();
			const table = drizzleTableOf(Task, {
				dialect: store.dialect,
				text: ["title"],
			});
			for (const statement of createStatementsOf(
				[table],
				(store.db as unknown as { dialect: DdlDialect }).dialect,
				store.dialect === "postgres",
			))
				await store.run(statement);
			const provider = drizzleProvider({
				db: store.db,
				tables: { Task: table },
			});
			return { provider, tasks: tasksOf(provider, deletion) };
		};

		it("leave what memory is left with, on random writes (#664)", async () => {
			for (const deletion of ["soft", "hard"] as const) {
				const { tasks } = await ready(deletion);
				const memory = tasksOf(inMemoryProvider(), deletion);
				const random = randomOf(664);
				const pick = <Value>(values: readonly Value[]) =>
					values[Math.floor(random() * values.length)] as Value;
				for (let index = 0; index < 120; index++) {
					const task = new Task({
						list: pick(["a", "b", "c"]),
						status: pick(["open", "done"]),
						title: pick(["São Paulo", "sao", undefined]),
						tries: pick([1, 5, undefined]),
						left: pick([undefined, 2, 5]),
						cost: pick([0.5, -2, undefined]),
						until: pick([
							undefined,
							"2020-01-01T00:00:00.000Z",
							"2999-01-01T00:00:00.000Z",
						]),
					});
					await tasks.create(task);
					await memory.create(task);
				}
				const plain = async (from: typeof memory) =>
					(
						await from.findMany({
							orderBy: [{ key: "id" }],
							withDeleted: true,
							withExpired: true,
						})
					).map((task) => {
						const { updatedAt, deletedAt, ...rest } = task.toJSON() as Record<
							string,
							unknown
						>;
						return {
							...rest,
							updated: updatedAt !== undefined,
							deleted: deletedAt !== undefined,
						};
					});
				for (let index = 0; index < 60; index++) {
					const where = pick([
						{ list: "a", status: "open" },
						{ tries: { gte: 3 } },
						{ or: [{ cost: { lt: 0 } }, { list: "b" }] },
						{ title: { contains: "sao" }, status: { not: "gone" } },
						{ title: { startsWith: "São", exact: true } },
						{ status: undefined },
					]) as { list: string };
					const limit = pick([1, 5, 40, 200]);
					const kind = random();
					const left = pick([-1, 0, 1]);
					const set = pick([
						{ status: "late", cost: null },
						{ title: "Belém" },
						{ title: null, tries: 0 },
						{ list: "c" },
					]) as { status: string };
					const run = (on: typeof memory) =>
						(kind < 0.45
							? on.patchMany({ where, set, limit })
							: kind < 0.93
								? on.incrementMany({
										where,
										by: { tries: 2, cost: 0.5, left },
										limit,
									})
								: on.deleteMany({ where, limit })
						).catch((error) => {
							if (error instanceof InvalidRepositoryIncrement)
								return error.message;
							expect(error).toBeInstanceOf(RepositoryLimitExceeded);
							return "past";
						});
					expect(await run(tasks)).toEqual(await run(memory));
				}
				expect(await plain(tasks)).toEqual(await plain(memory));
				// The folded text goes with the text.
				for (const contains of ["belem", "sao"]) {
					expect(await tasks.count({ where: { title: { contains } } })).toBe(
						await memory.count({ where: { title: { contains } } }),
					);
				}
			}
		});

		it("one past its limit writes nothing, in a transaction that goes on (#664)", async () => {
			const { provider, tasks } = await ready();
			for (let index = 0; index < 3; index++)
				await tasks.create(new Task({ list: "a", status: "open" }));
			const context = {
				entity: Task,
				name: "Tasks",
				unique: ["id"],
				env: {},
			} as never;
			await provider.transaction?.(async (inside) => {
				const write = (limit: number) =>
					inside.writeMany?.(
						context,
						{ where: { list: "a" } },
						{ limit, set: { status: "late" } },
					);
				expect(await write(2)).toBeUndefined();
				expect(await inside.count(context, { where: { status: "late" } })).toBe(
					0,
				);
				expect(await write(3)).toEqual({ count: 3 });
			});
			expect(await tasks.count({ where: { status: "late" } })).toBe(3);
			await provider
				.transaction?.(async (inside) => {
					await inside.writeMany?.(
						context,
						{ where: { list: "a" } },
						{ limit: 3, remove: true },
					);
					throw new Error("undone");
				})
				.catch(() => {});
			expect(await tasks.count()).toBe(3);
		});

		it("writes at once count each row once, and none past the limit (#664)", async () => {
			const { tasks } = await ready();
			for (let index = 0; index < 40; index++)
				await tasks.create(new Task({ list: "a", status: "open", tries: 0 }));
			// Of ten that take the open ones, each row is taken by one.
			const taken = await Promise.all(
				Array.from({ length: 10 }, (_, index) =>
					tasks.patchMany({
						where: { list: "a", status: "open" },
						set: { status: `by ${index}` },
						limit: 40,
					}),
				),
			);
			expect(taken.reduce((sum, { count }) => sum + count, 0)).toBe(40);
			await Promise.all(
				Array.from({ length: 10 }, () =>
					tasks.incrementMany({
						where: { list: "a" },
						by: { tries: 1 },
						limit: 40,
					}),
				),
			);
			const all = await tasks.findMany();
			expect(all.every(({ tries }) => tries === 10)).toBe(true);
			expect(all.every(({ version }) => version === 12)).toBe(true);
			// Rows are added while one with a limit runs: it writes at most that many.
			const [written] = await Promise.all([
				tasks
					.deleteMany({ where: { list: "a" }, limit: 40 })
					.catch(() => ({ count: 0 })),
				...Array.from({ length: 5 }, () =>
					tasks.create(new Task({ list: "a", status: "open" })),
				),
			]);
			expect(await tasks.count()).toBe(45 - written.count);
		});

		it("a sum that a key cannot hold is refused, in a transaction that goes on (#664)", async () => {
			const { provider, tasks } = await ready();
			await tasks.create(
				new Task({ list: "a", status: "open", tries: 3, cost: 1.7e308 }),
			);
			await tasks.create(
				new Task({ list: "a", status: "open", tries: 2 ** 31 - 2, cost: 1 }),
			);
			const context = {
				entity: Task,
				name: "Tasks",
				unique: ["id"],
				env: {},
			} as never;
			await provider.transaction?.(async (inside) => {
				for (const [key, delta, most] of [
					["cost", 1.7e308, Number.MAX_VALUE],
					["tries", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
				] as const) {
					expect(
						await inside.writeMany?.(
							context,
							{ where: { list: "a" } },
							{
								limit: 9,
								deltas: { [key]: delta },
								bounds: { [key]: { minimum: -most, maximum: most } },
							},
						),
					).toEqual({ count: 0, outside: [key] });
				}
				expect(await inside.count(context, {})).toBe(2);
			});
			for (const by of [
				{ cost: 1.7e308 },
				{ tries: Number.MAX_SAFE_INTEGER },
			]) {
				await expect(
					tasks.incrementMany({ where: { list: "a" }, by, limit: 9 }),
				).rejects.toBeInstanceOf(InvalidRepositoryIncrement);
			}
			expect((await tasks.findMany()).map(({ tries }) => tries).sort()).toEqual(
				[2 ** 31 - 2, 3],
			);
		});

		it("a stock that many calls reduce at once never goes below its minimum (#664)", async () => {
			const { tasks } = await ready();
			for (let index = 0; index < 5; index++) {
				await tasks.create(new Task({ list: "a", status: "open", left: 7 }));
			}
			const taken = await Promise.allSettled(
				Array.from({ length: 12 }, () =>
					tasks.incrementMany({
						where: { list: "a" },
						by: { left: -2 },
						limit: 5,
					}),
				),
			);
			expect(taken.filter(({ status }) => status === "fulfilled")).toHaveLength(
				3,
			);
			for (const one of taken) {
				if (one.status === "rejected") {
					expect(one.reason).toBeInstanceOf(InvalidRepositoryIncrement);
				}
			}
			expect((await tasks.findMany()).map(({ left }) => left)).toEqual([
				1, 1, 1, 1, 1,
			]);
		});

		it("writes as many rows as the limit may be (#664)", async () => {
			const { provider, tasks } = await ready("hard");
			const context = {
				entity: Task,
				name: "Tasks",
				unique: ["id"],
				env: {},
			} as never;
			await provider.transaction?.(async (inside) => {
				const row = new Task({ list: "a", status: "open" }).toJSON() as object;
				for (let index = 0; index < 5_100; index++)
					await inside.insert(context, { ...row, id: `id-${index}` });
			});
			expect(
				await tasks.incrementMany({
					where: { list: "a" },
					by: { tries: 1 },
					limit: 10_000,
				}),
			).toEqual({ count: 5_100 });
			expect(
				await tasks.deleteMany({ where: { tries: 1 }, limit: 10_000 }),
			).toEqual({ count: 5_100 });
		});
	});
}
