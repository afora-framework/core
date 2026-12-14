import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: Buffer }>();
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const app = new Hono();

const problem = (c: Context, status: number, title: string, detail?: string) =>
	c.body(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }), status as 400, {
		"Content-Type": "application/problem+json",
	});

const secret = () => process.env.JWT_SECRET ?? "";

const hashPassword = (password: string, salt: string) => scryptSync(password, salt, 64);

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "The body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return {
			ok: false,
			res: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")),
		};
	}
	return { ok: true, data: r.data };
}

async function auth(c: Context, next: Next) {
	const h = c.req.header("Authorization");
	const token = h ? /^Bearer\s+(\S+)$/i.exec(h)?.[1] : undefined;
	if (!token || !secret()) return problem(c, 401, "Unauthorized", "A valid bearer token is required");
	try {
		const payload = await verify(token, secret(), "HS256");
		if (typeof payload.sub !== "string" || !organizers.has(payload.sub)) throw new Error("subject");
		c.set("organizerId" as never, payload.sub as never);
	} catch {
		return problem(c, 401, "Unauthorized", "A valid bearer token is required");
	}
	await next();
}

app.post("/api/organizers", async (c) => {
	const b = await readBody(c, signupSchema);
	if (!b.ok) return b.res;
	const { name, email: em, password: pw } = b.data;
	if (emailIndex.has(em)) return problem(c, 409, "Conflict", "The email is taken");
	const id = randomUUID();
	const salt = randomBytes(16).toString("hex");
	const o = { id, name, email: em, salt, hash: hashPassword(pw, salt) };
	organizers.set(id, o);
	emailIndex.set(em, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const b = await readBody(c, loginSchema);
	if (!b.ok) return b.res;
	const id = emailIndex.get(b.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const salt = o?.salt ?? "0000000000000000";
	const h = hashPassword(b.data.password, salt);
	if (!o || !timingSafeEqual(h, o.hash)) return problem(c, 401, "Unauthorized", "Invalid email or password");
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 3600 * 24 }, secret(), "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

const ownEvent = (c: Context): Event | undefined => {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === (c.get("organizerId" as never) as string) ? e : undefined;
};

app.post("/api/events", auth, async (c) => {
	const b = await readBody(c, eventSchema);
	if (!b.ok) return b.res;
	if (slugs.has(b.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
	const e: Event = { id: randomUUID(), organizerId: c.get("organizerId" as never) as string, ...b.data };
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return c.json({ event: e }, 201);
});

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const b = await readBody(c, patchSchema);
	if (!b.ok) return b.res;
	if (b.data.title !== undefined) e.title = b.data.title;
	if (b.data.capacity !== undefined) e.capacity = b.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const b = await readBody(c, ticketSchema);
	if (!b.ok) return b.res;
	const list = tickets.get(e.id) ?? [];
	if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: e.id, buyerEmail: b.data.buyerEmail };
	list.push(t);
	tickets.set(e.id, list);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
