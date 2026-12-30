/**
 * What the store holds once the application is gone, read with no application:
 * nothing lost, nothing twice, and the invariants a loaded run can see.
 */
import { Database } from "bun:sqlite";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { tablesFor } from "../src/schema.ts";

type Row = Record<string, unknown>;

export async function rowsOf(url: string) {
	const postgres = url.startsWith("postgres");
	const client = postgres
		? new SQL(url, { max: 1, connection: { application_name: "load-probe" } })
		: new Database(url);
	// Both drivers select the same way; the types of the two dialects differ.
	const db = (postgres
		? drizzlePostgres({ client: client as SQL })
		: drizzle(client as Database)) as unknown as {
		select(): { from(table: unknown): Promise<Row[]> };
	};
	const tables = tablesFor(postgres ? "postgres" : "sqlite");
	return {
		all: async (name: keyof typeof tables) =>
			await db.select().from(tables[name]),
		close: async () => {
			if (client instanceof Database) client.close();
			else await client.end();
		},
	};
}

/** The edition and the reader a delivery is of. */
const about = (row: Row) => {
	const payload =
		typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
	return payload as { editionId: string; membershipId: string };
};

export interface Expected {
	readonly members: readonly string[];
	/** Readers who opened a checkout and did not pay. */
	readonly pending: readonly string[];
	readonly planId: string;
	/** The ids of the events of the payments. */
	readonly events: readonly string[];
	readonly drafts: number;
	/** The editions sent while the application was up. */
	readonly editions: readonly string[];
	/** The edition it was stopped in the middle of. */
	readonly stopped: string;
	/** Every mail: to whom, of what. */
	readonly mails: readonly (readonly [string, string, number])[];
	readonly email: (id: string) => string;
}

/** The claims that do not hold, and how many deliveries are dead. */
export async function verify(url: string, expected: Expected) {
	const store = await rowsOf(url);
	const broken: string[] = [];
	const claim = (name: string, ok: boolean, found: unknown) => {
		if (!ok) broken.push(`${name} (${JSON.stringify(found)})`);
	};
	try {
		const { members, pending, events } = expected;

		const memberships = await store.all("Membership");
		claim(
			"nothing lost: each reader has their membership",
			memberships.length === members.length + pending.length,
			memberships.length,
		);
		const status = new Map(memberships.map((row) => [row.id, row]));
		claim(
			"plan: each member is active on the plan that was paid",
			members.every((id) => {
				const row = status.get(id);
				return row?.status === "active" && row.planId === expected.planId;
			}),
			members.length,
		);
		claim(
			"paying: who did not pay is pending",
			pending.every((id) => status.get(id)?.status === "pending"),
			pending.length,
		);

		const kept = await store.all("GatewayEvent");
		claim(
			"once: each event is kept once and handled",
			kept.length === events.length && kept.every((row) => row.handled),
			kept.length,
		);
		const records = [
			...(await store.all("Payment")),
			...(await store.all("BillingNotice")),
		].map((row) => row.eventId as string);
		claim(
			"once: each event has one record",
			records.sort().join() === [...events].sort().join(),
			records.length,
		);

		const editions = await store.all("Edition");
		const drafts = editions.filter((row) => row.status === "draft").length;
		claim(
			"nothing lost, nothing twice: each draft answered 201 is kept once",
			drafts === expected.drafts,
			{ kept: drafts, answered: expected.drafts },
		);
		const sent = new Set(
			editions.filter((row) => row.status === "sent").map((row) => row.id),
		);
		claim(
			"nothing lost: each scheduled edition is sent",
			[...expected.editions, expected.stopped].every((id) => sent.has(id)),
			sent.size,
		);

		// The subject of a mail is the title of its edition.
		const titles = new Map(editions.map((row) => [row.id, row.title]));
		const mailed = new Map<string, number>();
		for (const [to, subject] of expected.mails) {
			const key = `${subject} ${to}`;
			mailed.set(key, (mailed.get(key) ?? 0) + 1);
		}
		const twice = [...mailed.values()].filter((times) => times > 1).length;
		claim("nothing twice: no mail is sent twice", twice === 0, twice);
		let missing = 0;
		for (const id of expected.editions) {
			for (const member of members) {
				const key = `${titles.get(id)} ${expected.email(member)}`;
				if (!mailed.has(key)) missing += 1;
			}
		}
		claim(
			"nothing lost: each member gets each edition",
			missing === 0,
			missing,
		);
		const others = new Set(pending.map(expected.email));
		claim(
			"ended: no mail to who is not a member",
			!expected.mails.some(([to]) => others.has(to)),
			others.size,
		);

		const deliveries = await store.all("Delivery");
		const delivered = deliveries.filter(
			(row) =>
				row.target === "deliverEdition" &&
				about(row).editionId === expected.stopped,
		);
		const done = delivered.filter((row) => row.status === "done");
		const left = delivered.filter((row) => row.status === "pending");
		claim(
			"nothing lost at stop: a delivery for each member, done or pending",
			delivered.length === members.length &&
				done.length + left.length === members.length,
			{ done: done.length, pending: left.length, of: delivered.length },
		);
		const title = titles.get(expected.stopped);
		claim(
			"nothing twice at stop: a mail for each done delivery and no other",
			done.every((row) =>
				mailed.has(`${title} ${expected.email(about(row).membershipId)}`),
			) &&
				left.every(
					(row) =>
						!mailed.has(`${title} ${expected.email(about(row).membershipId)}`),
				),
			done.length,
		);

		const dead = deliveries.filter((row) => row.status === "dead").length;
		return { broken, dead, left: left.length };
	} finally {
		await store.close();
	}
}
