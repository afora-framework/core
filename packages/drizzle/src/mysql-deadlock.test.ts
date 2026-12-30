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
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
	jobOf,
} from "@afora/core/experimental";
import { drizzle } from "drizzle-orm/mysql2";
import type { PoolConnection } from "mysql2/promise";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { drizzleProvider, drizzleTableOf } from "./index";

/*
 * The deadlock of a duplicate check (#681). Two inserts of one key wait for
 * the one that holds it; when its row goes, rolled back here, purged after a
 * delete elsewhere, both keep a shared lock of the gap and ask to insert into
 * it. InnoDB ends one, which tries again where no code of the caller ran.
 */
setDefaultTimeout(60_000);

class Coupon extends entityOf(
	blueprintOf((ctx) => ({ code: ctx.string({ max: 40 }) })),
	{ name: "Coupon", unique: ["code"] },
) {}

const coupons = {
	entity: Coupon,
	name: "Coupons",
	unique: ["id", "code"],
	env: {},
} as unknown as RepositoryContext;

/** Until `count` statements on the server wait for a lock of this database. */
const waiting = async (scratch: ScratchDatabase, count: number) => {
	for (let attempt = 0; attempt < 200; attempt++) {
		const [rows] = await scratch.pool.query(
			"select count(*) as n from information_schema.processlist where db = database() and command <> 'Sleep' and info like 'insert into%' and id <> connection_id()",
		);
		if (Number((rows as { n: number }[])[0]?.n) >= count) {
			// Sent is not yet waiting: a moment for the lock to be asked.
			await Bun.sleep(300);
			return;
		}
		await Bun.sleep(25);
	}
	throw new Error("the inserts never waited");
};

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`duplicate checks on ${server}`, () => {
		let scratch: ScratchDatabase;
		let holder: PoolConnection;
		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "deadlock");
			await scratch.pool.query(
				"create table coupon (id varchar(255) primary key, createdAt datetime(3) not null, updatedAt datetime(3), deletedAt datetime(3), code varchar(40) not null, unique key coupon_code_unique (code)) collate utf8mb4_0900_bin".replace(
					"utf8mb4_0900_bin",
					server === "MariaDB" ? "utf8mb4_nopad_bin" : "utf8mb4_0900_bin",
				),
			);
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		const provider = () =>
			drizzleProvider({
				db: drizzle(scratch.pool),
				tables: {
					Coupon: drizzleTableOf(Coupon, { dialect: "mysql" }),
					Delivery: drizzleTableOf(Delivery, {
						dialect: "mysql",
						indexes: DeliveryIndexes,
					}),
				},
				migrations: "apply",
				createTables: true,
			});

		/** Two of `work` that wait for a key that is then given up. */
		const overAGoneRow = async (
			hold: string,
			work: () => Promise<unknown>,
		): Promise<PromiseSettledResult<unknown>[]> => {
			holder = await scratch.pool.getConnection();
			try {
				await holder.beginTransaction();
				await holder.query(hold);
				const both = Promise.allSettled([work(), work()]);
				await waiting(scratch, 2);
				await holder.rollback();
				return await both;
			} finally {
				// Nothing to undo once it was rolled back.
				await holder.rollback();
				holder.release();
			}
		};

		it("a create of a unique key gives the one row and a violation, not a deadlock (#681)", async () => {
			const store = provider();
			let n = 0;
			const results = await overAGoneRow(
				"insert into coupon (id, createdAt, code) values ('held', now(3), 'SAVE')",
				() =>
					store.insert(coupons, {
						id: `c${n++}`,
						createdAt: new Date().toISOString(),
						code: "SAVE",
					}),
			);
			expect(results.map(({ status }) => status).sort()).toEqual([
				"fulfilled",
				"rejected",
			]);
			const lost = results.find(({ status }) => status === "rejected");
			expect((lost as PromiseRejectedResult).reason.name).toBe(
				"RepositoryUniqueViolation",
			);
		});

		it("inside a transaction of the caller nothing runs again (#681)", async () => {
			const store = provider();
			await scratch.pool.query("delete from coupon");
			let runs = 0;
			let n = 0;
			const results = await overAGoneRow(
				"insert into coupon (id, createdAt, code) values ('held', now(3), 'MINE')",
				() =>
					(store.transaction as NonNullable<typeof store.transaction>)(
						async (tx) => {
							runs++;
							await tx.insert(coupons, {
								id: `t${n++}`,
								createdAt: new Date().toISOString(),
								code: "MINE",
							});
						},
					),
			);
			expect(runs).toBe(2);
			expect(
				results
					.map((result) =>
						result.status === "fulfilled" ? "stored" : result.reason.name,
					)
					.sort(),
			).toEqual(["RepositoryDeadlock", "stored"]);
		});

		it("two enqueues of one key store one job (#681)", async () => {
			const stored = provider();
			const Deliveries = deliveriesOf();
			class Handle extends useCaseOf({
				name: "Handle",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
			}) {
				override async execute() {
					return {};
				}
			}
			class Ask extends useCaseOf({
				name: "Ask",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				dependencies: { handle: jobOf("handle", Handle) },
			}) {
				override async execute({ handle } = this.dependencies) {
					await handle.enqueue({}, { key: "tea" });
					return {};
				}
			}
			const Shop = commandOf({ name: "Shop", useCases: { ask: Ask } });
			const app = applicationOf({
				name: "deadlock",
				provider: stored,
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Handle, Ask },
				commands: { Shop },
				delivery: { repository: Deliveries },
				jobs: { handle: { run: Handle } },
			});
			await app.migrate({ mode: "apply" });
			const results = await overAGoneRow(
				"insert into delivery (id, createdAt, version, kind, queue, target, status, dueAt, attempts, payload, `key`) values ('held', now(3), 1, 'job', 'default', 'handle', 'pending', now(3), 0, '{}', 'handle:tea')",
				() => app.commands.Shop.run("ask", {}),
			);
			expect(results.map(({ status }) => status)).toEqual([
				"fulfilled",
				"fulfilled",
			]);
			const [rows] = await scratch.pool.query("select `key` from delivery");
			expect(rows as unknown).toEqual([{ key: "handle:tea" }]);
		});

		it("two jobs that enqueue one key both succeed (#681)", async () => {
			const stored = provider();
			const Deliveries = deliveriesOf();
			class Inner extends useCaseOf({
				name: "Inner",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
			}) {
				override async execute() {
					return {};
				}
			}
			class Outer extends useCaseOf({
				name: "Outer",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				dependencies: { inner: jobOf("inner", Inner) },
			}) {
				override async execute({ inner } = this.dependencies) {
					await inner.enqueue({}, { key: "once" });
					return {};
				}
			}
			const app = applicationOf({
				name: "deadlock-jobs",
				provider: stored,
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Inner, Outer },
				delivery: { repository: Deliveries },
				jobs: { inner: { run: Inner }, outer: { run: Outer } },
			});
			await app.migrate({ mode: "apply" });
			await scratch.pool.query("delete from delivery");
			await app.jobs.outer.enqueue({});
			await app.jobs.outer.enqueue({});
			holder = await scratch.pool.getConnection();
			try {
				await holder.beginTransaction();
				await holder.query(
					"insert into delivery (id, createdAt, version, kind, queue, target, status, dueAt, attempts, payload, `key`) values ('held', now(3), 1, 'job', 'default', 'inner', 'pending', now(3), 0, '{}', 'inner:once')",
				);
				const drained = app.deliveries.drain();
				await waiting(scratch, 2);
				await holder.rollback();
				await drained;
				// The job the two stored is due after their pass.
				await app.deliveries.drain();
			} finally {
				await holder.rollback();
				holder.release();
			}
			const [rows] = await scratch.pool.query(
				"select target, status, lastError from delivery order by target, id",
			);
			expect(rows as unknown).toEqual(
				["inner", "outer", "outer"].map((target) => ({
					target,
					status: "done",
					lastError: null,
				})),
			);
		});

		it("a repository of the application does the same (#681)", async () => {
			const Coupons = repositoryOf({
				entity: Coupon,
				provider: provider(),
				actions: ["create"],
			});
			await scratch.pool.query("delete from coupon");
			const results = await overAGoneRow(
				"insert into coupon (id, createdAt, code) values ('held', now(3), 'ONCE')",
				() => Coupons.create(new Coupon({ code: "ONCE" })),
			);
			expect(
				results
					.map((result) =>
						result.status === "fulfilled" ? "stored" : result.reason.name,
					)
					.sort(),
			).toEqual(["RepositoryUniqueViolation", "stored"]);
		});
	});
}
