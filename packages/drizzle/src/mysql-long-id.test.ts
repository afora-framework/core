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
	entityOf,
	repositoryOf,
} from "@afora/core";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
	IdempotencyKey,
	idempotencyKeysOf,
} from "@afora/core/experimental";
import { drizzle } from "drizzle-orm/mysql2";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { drizzleProvider, drizzleTableOf } from "./index";

/*
 * `IdempotencyKey.id` has up to 256 characters, which `app.migrate` walks and
 * MariaDB must compare whole (#681).
 */
setDefaultTimeout(60_000);

class Session extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Session", plugins: (ctx) => [ctx.session] },
) {}

/** Equal in their first 255 characters, in the order they are stored. */
const IDS = ["c", "a", "d", "b"].map((end) => `${"x".repeat(255)}${end}`);
const SORTED = [...IDS].sort();

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`long ids on ${server}`, () => {
		let scratch: ScratchDatabase;
		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "long_id");
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		it("an application with idempotency, deliveries and sessions migrates twice (#681)", async () => {
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: {
					Delivery: drizzleTableOf(Delivery, {
						dialect: "mysql",
						indexes: DeliveryIndexes,
					}),
					IdempotencyKey: drizzleTableOf(IdempotencyKey, { dialect: "mysql" }),
					Session: drizzleTableOf(Session, { dialect: "mysql" }),
				},
				migrations: "apply",
				createTables: true,
			});
			const Deliveries = deliveriesOf();
			const IdempotencyKeys = idempotencyKeysOf();
			const app = applicationOf({
				name: "long-id",
				provider,
				entities: { Delivery, IdempotencyKey, Session },
				repositories: {
					Deliveries,
					IdempotencyKeys,
					Sessions: repositoryOf({ entity: Session, actions: ["create"] }),
				},
				delivery: { repository: Deliveries },
				idempotency: { repository: IdempotencyKeys },
			});
			await app.migrate({ mode: "apply" });
			const keys = repositoryOf({
				entity: IdempotencyKey,
				provider,
				actions: ["create", "findMany", "findCursor"],
			});
			const later = new Date(Date.now() + 3_600_000).toISOString();
			for (const id of IDS)
				await keys.create(
					new IdempotencyKey({
						id,
						operation: "Orders.place",
						fingerprint: "f",
						status: "done",
						claimedBy: "me",
						leaseUntil: later,
						keptUntil: later,
					} as never),
				);

			// One row a page: each cursor is an id that differs at its end only.
			await app.migrate({ mode: "apply", pageSize: 1 });
			await app.migrate({ mode: "apply", pageSize: 1 });

			for (const direction of ["asc", "desc"] as const) {
				const wanted = direction === "asc" ? SORTED : [...SORTED].reverse();
				const orderBy = [{ key: "id", direction }] as never;
				const listed = await keys.findMany({ orderBy, limit: 10 } as never);
				expect(listed.map((row) => row.id as string)).toEqual(wanted);
				const walked: string[] = [];
				let after: string | undefined;
				do {
					const page = await keys.findCursor({
						orderBy,
						limit: 1,
						...(after === undefined ? {} : { after }),
					} as never);
					walked.push(...page.items.map((row) => row.id as string));
					after = page.next;
				} while (after !== undefined && walked.length <= IDS.length);
				expect(walked).toEqual(wanted);
			}
		});
	});
}
