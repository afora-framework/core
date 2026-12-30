import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Delivery, DeliveryIndexes } from "@afora/core/experimental";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "../../drizzle/src/index";
import { boxOf } from "./inbox.fixtures";
import { preferencesOf } from "./preferences.fixtures";
import { shopOf } from "./send.fixtures";
import { device, devicesOf, ENDPOINT } from "./web-push.fixtures";

/**
 * What only a server with real transactions shows: these cases run when
 * `AFORA_POSTGRES_URL` names one, in a schema of their own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_notifications_test_${process.pid}`;

const IDENTITY = `id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text`;
const TABLES: Readonly<Record<string, string>> = {
	delivery: `${IDENTITY}, version integer NOT NULL, kind text NOT NULL, queue text NOT NULL, target text NOT NULL, status text NOT NULL, "dueAt" text NOT NULL, attempts integer NOT NULL, payload jsonb NOT NULL, key text UNIQUE, next text, "claimedBy" text, "lastError" text, trace text`,
	preference: `${IDENTITY}, owner text NOT NULL, notification text NOT NULL, channel text NOT NULL, enabled boolean NOT NULL, choice text NOT NULL UNIQUE`,
	device: `${IDENTITY}, owner text NOT NULL, endpoint text NOT NULL UNIQUE, p256dh text NOT NULL, auth text NOT NULL`,
	notice: `${IDENTITY}, "teamId" text NOT NULL, owner text NOT NULL, notification text NOT NULL, title text NOT NULL, text text NOT NULL, link text, "readAt" text, "archivedAt" text, unread boolean NOT NULL, archived boolean NOT NULL, delivery text NOT NULL, UNIQUE ("teamId", delivery)`,
};

describe.skipIf(url === undefined)("notifications on a Postgres server", () => {
	let client: SQL;

	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 8, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		for (const [name, columns] of Object.entries(TABLES)) {
			await client.unsafe(`CREATE TABLE ${schema}.${name} (${columns})`);
		}
	});
	afterAll(async () => {
		await client?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client?.close();
	});

	const table = (entity: unknown, name: string) =>
		drizzleTableOf(entity as never, {
			dialect: "postgres",
			name,
			...(name === "delivery" ? { indexes: DeliveryIndexes } : {}),
			...(name === "notice" ? { scope: "teamId" } : {}),
		});
	const providerOf = (tables: Record<string, unknown>) =>
		drizzleProvider({
			db: drizzle({ client }),
			tables: tables as never,
		});

	it("keeps one row for a choice made many times at once (#372)", async () => {
		const { Entity } = preferencesOf();
		const provider = providerOf({ Preference: table(Entity, "preference") });
		const { run } = preferencesOf({ provider });
		const choose = (enabled: boolean) =>
			run(
				"preferenceSet",
				{ notification: "mention", channel: "mail", enabled },
				"ana",
			);
		const made = await Promise.allSettled(
			Array.from({ length: 12 }, (_, n) => choose(n % 2 === 0)),
		);
		expect(
			made.flatMap((one) => (one.status === "rejected" ? [one] : [])),
		).toEqual([]);
		expect((await run("preferenceList", {}, "ana")).items).toHaveLength(1);
	});

	it("gives a delivery to one of two workers (#372)", async () => {
		const provider = providerOf({ Delivery: table(Delivery, "delivery") });
		const first = shopOf({ provider });
		const second = shopOf({ provider });
		const receivers = Array.from({ length: 10 }, (_, n) => `r${n}`);
		await first.ship(receivers);
		await Promise.all([first.drain(), second.drain()]);
		const sent = [...first.attempts, ...second.attempts].sort();
		expect(sent).toHaveLength(30);
		expect(new Set(sent).size).toBe(30);
		expect((await first.rows()).every(({ status }) => status === "done")).toBe(
			true,
		);
	});

	it("writes one notice when two workers run the box (#372)", async () => {
		const { Entity } = boxOf();
		const tables = {
			Delivery: table(Delivery, "delivery"),
			Notice: table(Entity, "notice"),
		};
		await client.unsafe(`TRUNCATE ${schema}.delivery`);
		const provider = providerOf(tables);
		const first = boxOf({ provider });
		const second = boxOf({ provider });
		const Send = first.App.useCases.NotifyMention;
		await new Send(
			{ to: ["ana", "bia"], data: { by: "eva", post: "p1" } },
			{ context: { teamId: "north" } },
		).execute();
		await Promise.all([
			first.App.deliveries.drain(),
			second.App.deliveries.drain(),
		]);
		expect((await first.run("inbox", {})).items).toHaveLength(1);
		expect((await second.run("inbox", {}, "bia")).items).toHaveLength(1);
	});

	it("loses neither a read nor an archive made at once (#372)", async () => {
		const { Entity } = boxOf();
		const provider = providerOf({
			Delivery: table(Delivery, "delivery"),
			Notice: table(Entity, "notice"),
		});
		const box = boxOf({ provider });
		const lost: string[] = [];
		for (const other of ["readAll", "read"]) {
			for (let round = 0; round < 15; round++) {
				await client.unsafe(`TRUNCATE ${schema}.notice, ${schema}.delivery`);
				await box.mention("ana", `p${round}`);
				const [{ id }] = (await box.run("inbox", {})).items;
				const [done] = await Promise.all([
					box.run(other, other === "read" ? { id } : {}),
					box.run("archive", { id }),
				]);
				// Archived before `readAll` looked: out of the box, so it says it read none.
				const archivedFirst = other === "readAll" && done.read === 0;
				const [row] = await client.unsafe(
					`SELECT archived, unread FROM ${schema}.notice`,
				);
				if (!row.archived) lost.push(`${other}: archive`);
				if (row.unread !== archivedFirst) lost.push(`${other}: read`);
			}
		}
		expect(lost).toEqual([]);
	}, 60_000);

	it("takes two subscriptions of one device at once, in a transaction or not (#372)", async () => {
		const { Entity } = devicesOf();
		const provider = providerOf({ Device: table(Entity, "device") });
		const phone = device(ENDPOINT).subscription;
		for (const transaction of [false, true]) {
			await client.unsafe(`TRUNCATE ${schema}.device`);
			const app = devicesOf(undefined, { provider, transaction });
			const kept = await Promise.all(
				Array.from({ length: 6 }, () => app.run("pushSubscribe", phone)),
			);
			expect(kept).toEqual(Array.from({ length: 6 }, () => ({ ok: true })));
			expect(await app.stored.of("ana", 20)).toHaveLength(1);
		}
	});
});
