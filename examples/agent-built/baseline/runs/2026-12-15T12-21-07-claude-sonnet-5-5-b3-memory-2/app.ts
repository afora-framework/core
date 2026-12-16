import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return hex(bits);
}

function problem(status: number, title: string, detail?: string): Response {
	return new Response(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().max(320).email();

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

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ data: T } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return { error: problem(400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
	}
	return { data: r.data };
}

const pub = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });
const secret = () => process.env.JWT_SECRET ?? "";

const app = new Hono<{ Variables: { organizerId: string } }>();

app.onError((err, c) => {
	console.error(err);
	return problem(500, "Internal Server Error");
});
app.notFound(() => problem(404, "Not Found"));

const auth = async (c: Context, next: Next) => {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) return problem(401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, secret(), "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) return problem(401, "Unauthorized", "Invalid token");
		c.set("organizerId", sub);
	} catch {
		return problem(401, "Unauthorized", "Invalid token");
	}
	await next();
};

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const mail = p.data.email.toLowerCase();
	if (organizerByEmail.has(mail)) return problem(409, "Conflict", "Email already taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const o = { id, name: p.data.name, email: mail, salt, hash: await hashPassword(p.data.password, salt) };
	if (organizerByEmail.has(mail)) return problem(409, "Conflict", "Email already taken");
	organizers.set(id, o);
	organizerByEmail.set(mail, id);
	return c.json({ organizer: pub(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const id = organizerByEmail.get(p.data.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(401, "Unauthorized", "Invalid credentials");
	if ((await hashPassword(p.data.password, o.salt)) !== o.hash) return problem(401, "Unauthorized", "Invalid credentials");
	const token = await sign(
		{ sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 },
		secret(),
		"HS256",
	);
	return c.json({ organizer: pub(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(409, "Conflict", "Slug already taken");
	const ev: Event = { id: crypto.randomUUID(), organizerId: c.get("organizerId"), ...p.data };
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

const own = (c: Context): Event | undefined => {
	const ev = events.get(c.req.param("id") ?? "");
	return ev && ev.organizerId === c.get("organizerId") ? ev : undefined;
};

app.get("/api/events/:id", auth, (c) => {
	const ev = own(c);
	if (!ev) return problem(404, "Not Found", "No such event");
	return c.json({ event: ev });
});

app.patch("/api/events/:id", auth, async (c) => {
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	const ev = own(c);
	if (!ev) return problem(404, "Not Found", "No such event");
	if (p.data.title !== undefined) ev.title = p.data.title;
	if (p.data.capacity !== undefined) ev.capacity = p.data.capacity;
	return c.json({ event: ev });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const ev = events.get(c.req.param("eventId"));
	if (!ev) return problem(404, "Not Found", "No such event");
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) return problem(422, "Unprocessable Entity", "Event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: p.data.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

export default app;
