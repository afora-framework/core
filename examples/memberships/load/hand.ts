/**
 * Three routes of the application by hand, for the cost comparison: Hono, a
 * compiled TypeBox check and Drizzle, on the same driver and table objects,
 * which `drizzleTableOf` of afora makes. No jobs, events or sockets.
 */
import type { Database } from "bun:sqlite";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { type Context, Hono } from "hono";
import { verify } from "hono/jwt";
import { tablesFor } from "../src/schema.ts";
import { draft, invalid, page, problem } from "./hand-refusals.ts";

/** A shared table, with the columns the routes name. */
type Table<Column extends string> = SQLiteTable & Record<Column, SQLiteColumn>;

const { Plan, Membership, Edition } = tablesFor("sqlite") as unknown as {
	Plan: Table<"createdAt">;
	Membership: Table<"id">;
	Edition: Table<"id">;
};

/** The declared keys of a row that hold a value, so that no other is sent. */
const only = (row: Record<string, unknown>, keys: readonly string[]) =>
	Object.fromEntries(
		keys.flatMap((key) => (row[key] == null ? [] : [[key, row[key]]])),
	);
const PLAN = ["id", "createdAt", "updatedAt", "name", "price", "gatewayPlanId"];
const EDITION = ["id", "createdAt", "writerId", "title", "body", "status"];
const MEMBERSHIP = [
	...["id", "createdAt", "updatedAt", "planId", "status", "subscriptionId"],
	...["paidThrough", "graceUntil", "revision"],
];

export function handApp(database: Database, secret: string) {
	const db = drizzle(database);
	const caller = async (c: Context) => {
		const token = c.req.header("authorization")?.replace(/^Bearer +/i, "");
		const claims = await verify(token ?? "", secret, "HS256").catch(() => null);
		return claims as { sub: string; scope: string } | null;
	};

	/** `work` in a transaction of its own, undone when a statement fails. */
	const transaction = <T>(work: () => T) => {
		db.run(sql`BEGIN`);
		try {
			const done = work();
			db.run(sql`COMMIT`);
			return done;
		} catch (error) {
			db.run(sql`ROLLBACK`);
			throw error;
		}
	};

	return new Hono()
		.get("/api/plans", (c) => {
			const asked = Object.entries(c.req.query()).map(([key, value]) => [
				key,
				/^-?\d+$/.test(value ?? "") ? Number(value) : value,
			]);
			const query = { limit: 20, offset: 0, ...Object.fromEntries(asked) };
			if (!page.Check(query)) return invalid(c, page, query);
			const { limit, offset } = query;
			const [rows, counted] = transaction(() => {
				const ordered = db
					.select()
					.from(Plan)
					.orderBy(sql`${desc(Plan.createdAt)} NULLS LAST`, sql`rowid`)
					.limit(limit);
				return [
					(offset ? ordered.offset(offset) : ordered).all(),
					db.select({ total: sql<number>`count(*)` }).from(Plan).all(),
				] as const;
			});
			const items = (rows as Record<string, unknown>[]).map((row) =>
				only(row, PLAN),
			);
			return c.json({ items, total: counted[0]?.total, limit, offset });
		})
		.get("/api/memberships/mine", async (c) => {
			const who = await caller(c);
			if (!who) return problem(c, "Unauthenticated");
			const [row] = db
				.select()
				.from(Membership)
				.where(eq(Membership.id, who.sub))
				.orderBy(sql`rowid`)
				.limit(1)
				.all() as Record<string, unknown>[];
			if (!row) return problem(c, "MembershipNotFound");
			const membership = only(row, MEMBERSHIP);
			if (membership.subscriptionId) membership.subscriptionId = "********";
			return c.json({ membership });
		})
		.post("/api/editions", async (c) => {
			const who = await caller(c);
			if (!who) return problem(c, "Unauthenticated");
			if (!who.scope.split(" ").includes("writer")) {
				return problem(c, "Forbidden");
			}
			const sent = c.req.header("content-type") ?? "";
			if (!/^application\/json\s*(;|$)/i.test(sent)) {
				return problem(c, "UnsupportedMediaType");
			}
			const read = await c.req.json().then(
				(value: unknown) => ({ value }),
				() => undefined,
			);
			if (!read) return problem(c, "InvalidRequestBody");
			// Trimmed, then checked: a blank text is no text.
			const input = Object.fromEntries(
				Object.entries(Object(read.value)).map(([key, value]) => [
					key,
					typeof value === "string" ? value.trim() : value,
				]),
			);
			if (!draft.Check(input)) return invalid(c, draft, input);
			const edition = {
				id: Bun.randomUUIDv7(),
				createdAt: new Date().toISOString(),
				writerId: who.sub,
				title: input.title,
				body: input.body,
				status: "draft",
				// Given as values, as the application gives them.
				...{ updatedAt: null, deletedAt: null, sendAt: null },
			};
			transaction(() => {
				db.select({ id: Edition.id })
					.from(Edition)
					.where(eq(Edition.id, edition.id))
					.limit(1)
					.all();
				db.insert(Edition).values(edition).run();
			});
			return c.json({ edition: only(edition, EDITION) });
		});
}
