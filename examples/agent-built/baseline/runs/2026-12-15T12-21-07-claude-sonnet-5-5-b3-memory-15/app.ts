import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldByEvent = new Map<string, number>();

const enc = new TextEncoder();
async function hash(password: string): Promise<string> {
	const d = await crypto.subtle.digest("SHA-256", enc.encode("salt:" + password));
	return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const problem = (c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) => {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, { "Content-Type": "application/problem+json" });
};

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().trim().max(254).pipe(z.email());

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z
		.string()
		.max(100)
		.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(c, 400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

async function auth(c: Context<Env>, next: Next) {
	const h = c.req.header("Authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) return problem(c, 401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, process.env.JWT_SECRET ?? "", "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			return problem(c, 401, "Unauthorized", "Invalid token");
		}
		c.set("organizerId", sub);
	} catch {
		return problem(c, 401, "Unauthorized", "Invalid token");
	}
	await next();
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if (!p.ok) return p.res;
	const mail = p.data.email.toLowerCase();
	if (organizerByEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const id = crypto.randomUUID();
	const o = { id, name: p.data.name, email: mail, passwordHash: await hash(p.data.password) };
	if (organizerByEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	organizers.set(id, o);
	organizerByEmail.set(mail, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if (!p.ok) return p.res;
	const id = organizerByEmail.get(p.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const h = await hash(p.data.password);
	if (!o || o.passwordHash !== h) return problem(c, 401, "Unauthorized", "Invalid email or password");
	const token = await sign(
		{ sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 * 24 },
		process.env.JWT_SECRET ?? "",
		"HS256",
	);
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if (!p.ok) return p.res;
	if (eventBySlug.has(p.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const ev: Event = { id: crypto.randomUUID(), organizerId: c.get("organizerId"), ...p.data };
	events.set(ev.id, ev);
	eventBySlug.add(ev.slug);
	return c.json({ event: ev }, 201);
});

const ownEvent = (c: Context<Env>): Event | undefined => {
	const ev = events.get(c.req.param("id") ?? "");
	return ev && ev.organizerId === c.get("organizerId") ? ev : undefined;
};

app.get("/api/events/:id", auth, (c) => {
	const ev = ownEvent(c);
	if (!ev) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const ev = ownEvent(c);
	if (!ev) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, patchSchema);
	if (!p.ok) return p.res;
	if (p.data.capacity !== undefined && p.data.capacity < (soldByEvent.get(ev.id) ?? 0)) {
		return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (p.data.title !== undefined) ev.title = p.data.title;
	if (p.data.capacity !== undefined) ev.capacity = p.data.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, ticketSchema);
	if (!p.ok) return p.res;
	const sold = soldByEvent.get(ev.id) ?? 0;
	if (sold >= ev.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: p.data.buyerEmail };
	tickets.set(t.id, t);
	soldByEvent.set(ev.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((_e, c) => problem(c, 500, "Internal Server Error"));

export default app;
