import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string; salt: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hash(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return toHex(bits);
}

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const bad = (detail?: string) => problem(400, "Bad Request", detail);

const emailSchema = z.string().trim().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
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
const ticketSchema = z.object({ buyerEmail: emailSchema });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: bad("Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return { ok: false, res: bad(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
	}
	return { ok: true, data: r.data };
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

const app = new Hono();

async function auth(c: Context, next: Next) {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
	const secret = process.env.JWT_SECRET;
	if (!m || !secret) return problem(401, "Unauthorized", "Missing or invalid token");
	try {
		const payload = await verify(m[1]!, secret, "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			return problem(401, "Unauthorized", "Invalid token");
		}
		c.set("organizerId" as never, sub as never);
	} catch {
		return problem(401, "Unauthorized", "Invalid token");
	}
	await next();
}

app.post("/api/organizers", async (c) => {
	const r = await readBody(c, signupSchema);
	if (!r.ok) return r.res;
	const email = r.data.email.toLowerCase();
	if (organizerByEmail.has(email)) return problem(409, "Conflict", "Email is already taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const passwordHash = await hash(r.data.password, salt);
	const o = { id, name: r.data.name, email, passwordHash, salt };
	organizers.set(id, o);
	organizerByEmail.set(email, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const r = await readBody(c, loginSchema);
	if (!r.ok) return r.res;
	const id = organizerByEmail.get(r.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(401, "Unauthorized", "Invalid email or password");
	const h = await hash(r.data.password, o.salt);
	if (h !== o.passwordHash) return problem(401, "Unauthorized", "Invalid email or password");
	const secret = process.env.JWT_SECRET ?? "";
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 86400 }, secret, "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

function ownEvent(c: Context): Event | undefined {
	const orgId = c.get("organizerId" as never) as string;
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === orgId ? e : undefined;
}

app.post("/api/events", auth, async (c) => {
	const r = await readBody(c, eventSchema);
	if (!r.ok) return r.res;
	if (slugs.has(r.data.slug)) return problem(409, "Conflict", "Slug is already taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId" as never) as string,
		title: r.data.title,
		slug: r.data.slug,
		capacity: r.data.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	const r = await readBody(c, patchSchema);
	if (!r.ok) return r.res;
	if (r.data.title !== undefined) e.title = r.data.title;
	if (r.data.capacity !== undefined) e.capacity = r.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(404, "Not Found", "No such event");
	const r = await readBody(c, ticketSchema);
	if (!r.ok) return r.res;
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) return problem(422, "Unprocessable Content", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: r.data.buyerEmail.toLowerCase() };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
