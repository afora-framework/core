/**
 * Three routes of the application by hand, for the cost comparison: Hono, a
 * compiled TypeBox check and Drizzle, on the same driver and table objects,
 * which `drizzleTableOf` of afora makes. No jobs, events or sockets.
 */
import { Database } from "bun:sqlite";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { type Context, Hono } from "hono";
import { verify } from "hono/jwt";
import Type from "typebox";
import { Compile } from "typebox/compile";
import { tablesFor } from "../src/schema.ts";

// biome-ignore lint/suspicious/noExplicitAny: the columns of the shared tables
const { Plan, Membership, Edition } = tablesFor("sqlite") as any;

const draft = Compile(
	Type.Object(
		{
			title: Type.String({
				minLength: 1,
				maxLength: 200,
				pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f]*$",
			}),
			body: Type.String({ minLength: 1 }),
		},
		{ additionalProperties: false },
	),
);

const PROBLEMS = {
	InvalidUseCaseInput: [400, "Invalid UseCase input.", "use-case"],
	Unauthenticated: [401, "Authentication is required.", "output"],
	Forbidden: [403, "The caller may not do this.", "output"],
	MembershipNotFound: [404, "Membership not found.", "use-case"],
} as const;

const problem = (c: Context, title: keyof typeof PROBLEMS, rest?: object) => {
	const [status, detail, layer] = PROBLEMS[title];
	const type = `urn:afora:exception:${title}`;
	const body = { type, title, status, detail, layer, ...rest };
	return c.body(JSON.stringify(body), status, {
		"content-type": "application/problem+json",
	});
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

	return new Hono()
		.get("/api/plans", (c) => {
			db.run(sql`BEGIN`);
			const rows = db
				.select()
				.from(Plan)
				.orderBy(sql`${desc(Plan.createdAt)} NULLS LAST`, sql`rowid`)
				.limit(20)
				.all() as Record<string, unknown>[];
			const [counted] = db
				.select({ total: sql<number>`count(*)` })
				.from(Plan)
				.all();
			db.run(sql`COMMIT`);
			return c.json({
				items: rows.map((row) => only(row, PLAN)),
				total: counted?.total,
				limit: 20,
				offset: 0,
			});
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
			const input = await c.req.json().catch(() => null);
			if (!draft.Check(input)) {
				const issues = [...draft.Errors(input)].map((error) => ({
					path: error.instancePath.split("/").slice(1),
					code: "invalid_value",
					message: error.message,
				}));
				return problem(c, "InvalidUseCaseInput", { issues });
			}
			const edition = {
				id: Bun.randomUUIDv7(),
				createdAt: new Date().toISOString(),
				writerId: who.sub,
				title: input.title.trim(),
				body: input.body.trim(),
				status: "draft",
				// Given as values, as the application gives them.
				...{ updatedAt: null, deletedAt: null, sendAt: null },
			};
			db.run(sql`BEGIN`);
			db.select({ id: Edition.id })
				.from(Edition)
				.where(eq(Edition.id, edition.id))
				.limit(1)
				.all();
			db.insert(Edition).values(edition).run();
			db.run(sql`COMMIT`);
			return c.json({ edition: only(edition, EDITION) });
		});
}

if (import.meta.main) {
	const database = new Database(process.env.MEMBERSHIPS_DB as string);
	const app = handApp(database, process.env.JWT_SECRET as string);
	const server = Bun.serve({ port: 0, fetch: app.fetch });
	process.on("message", (message: { id: number }) => {
		const { user, system } = process.cpuUsage();
		process.send?.({ id: message.id, result: user + system });
	});
	process.send?.({ url: server.url.href });
}
