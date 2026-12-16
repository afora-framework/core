import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Stored = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Stored>();
const organizersByEmail = new Map<string, Stored>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const ticketCounts = new Map<string, number>();
const tickets = new Map<string, Ticket>();

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) =>
	Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 20000 },
		key,
		256,
	);
	return toHex(bits);
}

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, { "content-type": "application/problem+json" });
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);
const email = z.string().trim().max(254).pipe(z.email());

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.infer<T> } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return {
			error: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")),
		};
	}
	return { data: r.data };
}

const publicOrganizer = (o: Stored): Organizer => ({ id: o.id, name: o.name, email: o.email });

const app = new Hono();

async function authenticate(c: Context): Promise<string | null> {
	const h = c.req.header("authorization");
	if (!h) return null;
	const m = /^Bearer\s+(.+)$/i.exec(h.trim());
	if (!m) return null;
	const secret = process.env.JWT_SECRET;
	if (!secret) return null;
	try {
		const payload = await verify(m[1]!, secret, "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) return null;
		return sub;
	} catch {
		return null;
	}
}

const unauthorized = (c: Context) => problem(c, 401, "Unauthorized", "A valid bearer token is required");

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const { name, email: mail, password: pw } = p.data;
	const key = mail.toLowerCase();
	if (organizersByEmail.has(key)) return problem(c, 409, "Conflict", "Email is already taken");
	const salt = crypto.randomUUID();
	const o: Stored = { id: crypto.randomUUID(), name, email: key, salt, hash: await hashPassword(pw, salt) };
	if (organizersByEmail.has(key)) return problem(c, 409, "Conflict", "Email is already taken");
	organizers.set(o.id, o);
	organizersByEmail.set(key, o);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const o = organizersByEmail.get(p.data.email.trim().toLowerCase());
	const salt = o?.salt ?? "none";
	const hash = await hashPassword(p.data.password, salt);
	if (!o || hash !== o.hash) return problem(c, 401, "Unauthorized", "Invalid email or password");
	const secret = process.env.JWT_SECRET ?? "";
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 3600 * 24 }, secret, "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return unauthorized(c);
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const e: Event = { id: crypto.randomUUID(), organizerId: uid, ...p.data };
	slugs.add(e.slug);
	events.set(e.id, e);
	return c.json({ event: e }, 201);
});

app.get("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return unauthorized(c);
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== uid) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return unauthorized(c);
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== uid) return problem(c, 404, "Not Found", "No such event");
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const sold = ticketCounts.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
	ticketCounts.set(e.id, sold + 1);
	tickets.set(t.id, t);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
