import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import {
	applicationOf,
	blueprintOf,
	memoryTracer,
	useCaseOf,
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
	deliveryContract,
	jobOf,
} from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2/promise";
import { recorded } from "../../../tests/support/record";
import {
	lockWait,
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* The deliveries of an application over MySQL and MariaDB (#681). */

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;

const Address = blueprintOf((ctx) => ({ to: ctx.string }));
const Nothing = blueprintOf(() => ({}));

/** An application over `provider` whose job `mail` `handle` runs. */
function mailOf(
	provider: ReturnType<typeof drizzleProvider>,
	handle: (to: string) => unknown,
	clock = manualClock(),
): Any {
	class Mail extends useCaseOf({
		name: "Mail",
		blueprint: Address,
		response: Nothing,
	}) {
		override async execute() {
			await handle(this.input.to);
			return {};
		}
	}
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: Address,
		response: Nothing,
		dependencies: { mail: jobOf("mail", Mail) },
	}) {
		override async execute({ mail } = this.dependencies) {
			await mail.enqueue({ to: this.input.to }, { key: this.input.to });
			return {};
		}
	}
	const Deliveries = deliveriesOf();
	return applicationOf({
		name: "mail",
		provider,
		runtime: { clock },
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { Ask, Mail },
		jobs: { mail: { run: Mail } },
		delivery: { repository: Deliveries },
	} as Any);
}

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`deliveries on ${server}`, () => {
		let scratch: ScratchDatabase;
		let address: string;
		const pools: Pool[] = [];
		let round = 0;

		const another = (connectionLimit = 8) => {
			const pool = createPool({ uri: address, connectionLimit });
			// A connection that is killed must not end the process.
			pool.on("connection", (connection) => {
				connection.on("error", () => {});
			});
			pools.push(pool);
			return pool;
		};

		/** A provider over a fresh table of `entity`. */
		const fresh = async (
			entity: typeof Delivery = Delivery,
			pool: Pool = scratch.pool,
		) => {
			round += 1;
			const table = drizzleTableOf(entity, {
				dialect: "mysql",
				name: `delivery_${round}`,
				indexes: DeliveryIndexes,
			});
			for (const statement of createStatementsOf(
				[table],
				new MySqlDialect() as never,
			))
				await scratch.pool.query(statement);
			return drizzleProvider({
				db: drizzle(pool),
				tables: { Delivery: table },
			});
		};

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "delivery");
			const [rows] = await scratch.pool.query("select database() as name");
			const target = new URL(url as string);
			target.pathname = (rows as { name: string }[])[0]?.name as string;
			address = target.href;
		});
		afterAll(async () => {
			for (const pool of pools) await pool.end();
			await scratch?.drop();
		});

		deliveryContract(
			recorded(server.toLowerCase(), { describe, it, expect }),
			() => fresh(),
		);

		it("a claim goes to one worker (#681)", async () => {
			const provider = await fresh(Delivery, another());
			const ran: string[] = [];
			const clock = manualClock();
			const workers = Array.from({ length: 50 }, () =>
				mailOf(provider, (to) => ran.push(to), clock),
			);
			const all = Array.from({ length: 20 }, (_, index) => `${index}@a.co`);
			for (const to of all) await new workers[0].useCases.Ask({ to }).execute();
			await Promise.all(workers.map((worker) => worker.deliveries.drain()));
			expect([...ran].sort()).toEqual([...all].sort());
		});

		/** Ends the connections that wait for a lock of this database. */
		const cut = async () => {
			await lockWait(scratch.pool);
			const [rows] = await scratch.pool.query(
				"select t.trx_mysql_thread_id as id from information_schema.innodb_trx t join information_schema.processlist p on p.id = t.trx_mysql_thread_id where t.trx_state = 'LOCK WAIT' and p.db = database()",
			);
			for (const { id } of rows as { id: number }[])
				await scratch.pool.query(`kill ${Number(id)}`);
		};

		/** A transaction that holds every delivery, until it is let go. */
		const hold = async () => {
			const holder = await scratch.pool.getConnection();
			await holder.query("begin");
			await holder.query(`select * from delivery_${round} for update`);
			return async () => {
				await holder.query("rollback");
				holder.release();
			};
		};

		/** The `columns` of every delivery. */
		const stored = async (columns = "status, attempts"): Promise<unknown> =>
			(await scratch.pool.query(`select ${columns} from delivery_${round}`))[0];

		it("a job whose connection drops while it is claimed runs once (#681)", async () => {
			const provider = await fresh(Delivery, another(2));
			const ran: string[] = [];
			const clock = manualClock();
			const app = mailOf(provider, (to) => ran.push(to), clock);
			await new app.useCases.Ask({ to: "a@a.co" }).execute();
			const release = await hold();
			// The claim waits for the row, and its connection is ended there.
			const first = app.deliveries.drain().catch(() => undefined);
			await cut();
			await release();
			await first;
			expect(ran).toEqual([]);
			// The claim was never committed: nobody holds the delivery.
			expect(await stored("status, attempts, claimedBy")).toEqual([
				{ status: "pending", attempts: 0, claimedBy: null },
			]);
			// One that could not be claimed is left alone for a while.
			clock.advance(60 * 60 * 1000);
			await app.deliveries.drain();
			await app.deliveries.drain();
			expect(ran).toEqual(["a@a.co"]);
		});

		it("a job whose connection drops before its mark is kept, and runs again only after its lease (#681)", async () => {
			const provider = await fresh(Delivery, another(2));
			const ran: string[] = [];
			const clock = manualClock();
			let release: (() => Promise<void>) | undefined;
			const app = mailOf(
				provider,
				async (to) => {
					ran.push(to);
					// The mark will wait for the row, to have its connection ended.
					if (ran.length === 1) release = await hold();
				},
				clock,
			);
			await new app.useCases.Ask({ to: "a@a.co" }).execute();
			const first = app.deliveries.drain().catch(() => undefined);
			while (release === undefined) await Bun.sleep(20);
			await cut();
			await release();
			await first;
			expect(await stored()).toEqual([{ status: "pending", attempts: 1 }]);
			await app.deliveries.drain();
			expect(ran).toHaveLength(1);
			clock.advance(60 * 60 * 1000);
			await app.deliveries.drain();
			expect(ran).toHaveLength(2);
			expect(await stored()).toEqual([{ status: "done", attempts: 2 }]);
			await app.deliveries.drain();
			expect(ran).toHaveLength(2);
		});

		for (const locked of [true, false]) {
			it(`a table without trace gets it from migrate ${locked ? "with" : "without"} a lock, and two at once go on (#670)`, async () => {
				await fresh();
				const name = `delivery_${round}`;
				await scratch.pool.query(`ALTER TABLE ${name} DROP COLUMN trace`);
				const appOf = () => {
					const Deliveries = deliveriesOf();
					return applicationOf({
						name: "mail",
						provider: drizzleProvider({
							db: drizzle(scratch.pool),
							tables: {
								Delivery: drizzleTableOf(Delivery, {
									dialect: "mysql",
									name,
									indexes: DeliveryIndexes,
								}),
							},
							migrations: "apply",
						}),
						entities: { Delivery },
						repositories: { Deliveries },
						delivery: { repository: Deliveries },
					} as Any) as Any;
				};
				let options = {};
				if (locked) {
					const lock = structuredClone(schemaLockOf(appOf().describe())) as Any;
					delete lock.entities.Delivery.fields.trace;
					options = { lock };
				}
				const report = await appOf().migrate({ ...options, mode: "check" });
				expect(report.entities.Delivery.notes).toEqual([
					expect.stringContaining('has no column "trace"'),
				]);
				await Promise.all(
					[appOf(), appOf()].map((app) =>
						app.migrate({ ...options, mode: "apply" }),
					),
				);
				const [columns] = await scratch.pool.query(
					`SHOW COLUMNS FROM ${name} LIKE 'trace'`,
				);
				expect(columns).toHaveLength(1);
			});
		}

		it("the trace of a delivery is kept in its column (#681)", async () => {
			const provider = await fresh(Delivery);
			class Send extends useCaseOf({
				name: "Send",
				blueprint: Nothing,
				response: Nothing,
			}) {
				override async execute() {
					return {};
				}
			}
			class Enqueue extends useCaseOf({
				name: "Enqueue",
				blueprint: Nothing,
				response: Nothing,
				steps: [{ enqueue: "send", input: {} }, { return: {} }],
			}) {}
			const trace = memoryTracer();
			const Deliveries = deliveriesOf();
			const app = applicationOf({
				name: "mail",
				provider,
				trace,
				useCases: { Enqueue, Send },
				jobs: { send: { run: Send } },
				entities: { Delivery },
				repositories: { Deliveries },
				delivery: { repository: Deliveries },
			} as Any) as Any;
			await new app.useCases.Enqueue({}).execute();
			expect((await app.deliveries.drain()).done).toBe(1);
			const run = trace.spans.find(({ name }) => name === "delivery job send");
			expect(trace.spans.find(({ id }) => id === run?.link)?.name).toBe(
				"step send (enqueue)",
			);
		});
	});
}
