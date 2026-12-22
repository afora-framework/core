import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * When a transaction takes its connection shows on a server only, with a pool
 * of one: these cases run when `AFORA_POSTGRES_URL` names one, in a schema of
 * their own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_lazy_test_${process.pid}`;
const WAIT = 500;

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note" },
) {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(url === undefined)("transactions on a Postgres server", () => {
	const connect = () =>
		new SQL(
			url as string,
			{ max: 1, connection: { search_path: schema } } as never,
		);
	let admin: SQL;
	const clients: SQL[] = [];

	beforeAll(async () => {
		admin = connect();
		await admin.unsafe(`CREATE SCHEMA ${schema}`);
		await admin.unsafe(
			`CREATE TABLE ${schema}.note (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)`,
		);
	});
	afterAll(async () => {
		await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		for (const client of [admin, ...clients]) await client?.close();
	});

	/** A pool of one connection, and a command that waits, then writes. */
	const setup = (transactions: "lazy" | "eager") => {
		const client = connect();
		clients.push(client);
		const provider = drizzleProvider({
			db: drizzle({ client }),
			tables: { Note: drizzleTableOf(Note, { dialect: "postgres" }) },
			transactions,
		});
		const Notes = repositoryOf({
			entity: Note,
			provider,
			actions: ["create", "count", "findMany"],
		});
		class Publish extends useCaseOf({
			name: "Publish",
			blueprint: blueprintOf((ctx) => ({
				title: ctx.string,
				kill: ctx.boolean,
			})),
			response: blueprintOf((ctx) => ({ title: ctx.string })),
			dependencies: { notes: Notes },
		}) {
			override async execute({ notes = this.dependencies.notes } = {}) {
				const { title, kill } = this.input;
				// A service that is not the database.
				if (!kill) await sleep(WAIT);
				await notes.create({ title });
				if (kill) {
					await admin.unsafe(
						`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction' AND query LIKE '%note%' AND pid <> pg_backend_pid()`,
					);
					await sleep(20);
					await notes.create({ title: `${title} again` });
				}
				return { title };
			}
		}
		const Publishing = commandOf({
			name: "Publishing",
			transaction: true,
			useCases: { publish: Publish },
		});
		return { client, provider, Notes, Publishing };
	};

	/** How long another query waited, sent while the command waits for its service. */
	const waited = async (transactions: "lazy" | "eager") => {
		const { client, Publishing } = setup(transactions);
		await client`SELECT 1`;
		const running = Publishing.run("publish", {
			title: transactions,
			kill: false,
		});
		await sleep(50);
		const started = performance.now();
		await client`SELECT 1`;
		const ms = performance.now() - started;
		await running;
		return ms;
	};

	it("with max: 1, another query does not wait for a command that calls a service first (#604)", async () => {
		expect(await waited("eager")).toBeGreaterThan(WAIT / 2);
		expect(await waited("lazy")).toBeLessThan(WAIT / 2);
		const titles = (await setup("lazy").Notes.findMany()).map(
			({ title }) => title,
		);
		expect(titles.sort()).toEqual(["eager", "lazy"]);
	});

	it("a connection lost after the first query rejects the call, and nothing is stored (#604)", async () => {
		const { Publishing, Notes } = setup("lazy");
		const outcome = await Promise.race([
			Publishing.run("publish", { title: "cut", kill: true }).then(
				() => "stored",
				() => "rejected",
			),
			sleep(4000).then(() => "hung"),
		]);
		expect(outcome).toBe("rejected");
		const titles = (await Notes.findMany()).map(({ title }) => title);
		expect(titles.filter((title) => title.startsWith("cut"))).toEqual([]);
	});

	it("a server nobody answers for rejects the call (#604)", async () => {
		const client = new SQL("postgres://nobody:x@127.0.0.1:1/none", {
			max: 1,
			connectionTimeout: 1,
		});
		const provider = drizzleProvider({
			db: drizzle({ client }),
			tables: { Note: drizzleTableOf(Note, { dialect: "postgres" }) },
		});
		const outcome = await Promise.race([
			provider
				.transaction?.((tx) =>
					repositoryOf({
						entity: Note,
						provider: tx,
						actions: ["count"],
					}).count(),
				)
				.then(
					() => "stored",
					() => "rejected",
				),
			sleep(4000).then(() => "hung"),
		]);
		expect(outcome).toBe("rejected");
	});

	for (const transactions of ["lazy", "eager"] as const) {
		it(`a nested transaction left open ends with the one around it, with ${transactions} (#604)`, async () => {
			const { provider, Notes } = setup(transactions);
			const notes = (tx: IRepositoryProvider) =>
				repositoryOf({ entity: Note, provider: tx, actions: ["create"] });
			const run = <Result>(
				on: IRepositoryProvider,
				work: (tx: IRepositoryProvider) => Promise<Result>,
			) => (on.transaction as NonNullable<typeof on.transaction>)(work);
			const go = Promise.withResolvers<void>();
			const wrote = Promise.withResolvers<void>();
			const title = (name: string) => ({ title: `${name}, ${transactions}` });
			let left: Promise<unknown> = Promise.resolve();
			await run(provider, async (tx) => {
				left = run(tx, async (inner) => {
					await notes(inner).create(title("left"));
					wrote.resolve();
					await go.promise;
					throw new Error("Too late.");
				}).catch((error: unknown) => error);
				await wrote.promise;
			});
			await run(provider, (tx) =>
				run(tx, async (inner) => {
					await notes(inner).create(title("next"));
					go.resolve();
					await left;
					await sleep(50);
				}),
			);
			expect(String(await left)).toContain("has ended");
			const stored = (await Notes.findMany()).map((note) => note.title);
			expect(stored).toContain(title("next").title);
			expect(stored).not.toContain(title("left").title);
		});
	}
});
