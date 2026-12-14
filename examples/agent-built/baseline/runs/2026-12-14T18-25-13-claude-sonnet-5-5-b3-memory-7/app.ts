import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string; salt: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
	return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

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
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const email = z.string().trim().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "invalid email");

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.object({ email, password: z.string().min(1).max(1000) });
const capacity = z.number().int().min(1).max(1_000_000_000);
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/, "slug must be lowercase letters, digits and hyphens"),
	capacity,
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: capacity.optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(400, "Bad Request", "body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

function publicOrganizer(o: Organizer): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

function secret(): string {
	return process.env.JWT_SECRET ?? "";
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

app.onError((_err, _c) => problem(500, "Internal Server Error"));
app.notFound(() => problem(404, "Not Found"));

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if (!p.ok) return p.res;
	const mail = p.data.email.toLowerCase();
	if (organizersByEmail.has(mail)) return problem(409, "Conflict", "email already taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const passwordHash = await hashPassword(p.data.password, salt);
	if (organizersByEmail.has(mail)) return problem(409, "Conflict", "email already taken");
	const org = { id, name: p.data.name, email: mail, passwordHash, salt };
	organizers.set(id, org);
	organizersByEmail.set(mail, id);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if (!p.ok) return p.res;
	const id = organizersByEmail.get(p.data.email.toLowerCase());
	const org = id ? organizers.get(id) : undefined;
	const hash = await hashPassword(p.data.password, org ? org.salt : "none");
	if (!org || hash !== org.passwordHash) return problem(401, "Unauthorized", "invalid email or password");
	const token = await sign(
		{ sub: org.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 },
		secret(),
		"HS256",
	);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.use("/api/events/*", async (c, next) => {
	// ticket purchase is public
	if (c.req.method === "POST" && /^\/api\/events\/[^/]+\/tickets\/?$/.test(c.req.path)) return next();
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m || !m[1]) return problem(401, "Unauthorized", "missing or invalid token");
	try {
		const payload = await verify(m[1], secret(), "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) return problem(401, "Unauthorized", "invalid token");
		c.set("organizerId", sub);
	} catch {
		return problem(401, "Unauthorized", "invalid token");
	}
	return next();
});

app.post("/api/events", async (c) => {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m || !m[1]) return problem(401, "Unauthorized", "missing or invalid token");
	let orgId: string;
	try {
		const payload = await verify(m[1], secret(), "HS256");
		if (typeof payload.sub !== "string" || !organizers.has(payload.sub)) {
			return problem(401, "Unauthorized", "invalid token");
		}
		orgId = payload.sub;
	} catch {
		return problem(401, "Unauthorized", "invalid token");
	}
	const p = await parse(c, eventSchema);
	if (!p.ok) return p.res;
	if (slugs.has(p.data.slug)) return problem(409, "Conflict", "slug already taken");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: orgId,
		title: p.data.title,
		slug: p.data.slug,
		capacity: p.data.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	soldCount.set(ev.id, 0);
	return c.json({ event: ev }, 201);
});

function ownEvent(id: string, orgId: string): Event | undefined {
	const ev = events.get(id);
	return ev && ev.organizerId === orgId ? ev : undefined;
}

app.get("/api/events/:id", (c) => {
	const ev = ownEvent(c.req.param("id"), c.get("organizerId"));
	if (!ev) return problem(404, "Not Found", "no such event");
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const ev = ownEvent(c.req.param("id"), c.get("organizerId"));
	if (!ev) return problem(404, "Not Found", "no such event");
	const p = await parse(c, patchSchema);
	if (!p.ok) return p.res;
	if (p.data.capacity !== undefined && p.data.capacity < (soldCount.get(ev.id) ?? 0)) {
		return problem(422, "Unprocessable Entity", "capacity is below the number of tickets already sold");
	}
	if (p.data.title !== undefined) ev.title = p.data.title;
	if (p.data.capacity !== undefined) ev.capacity = p.data.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) return problem(404, "Not Found", "no such event");
	const p = await parse(c, ticketSchema);
	if (!p.ok) return p.res;
	const sold = soldCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) return problem(422, "Unprocessable Entity", "the event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: p.data.buyerEmail.toLowerCase() };
	tickets.set(t.id, t);
	soldCount.set(ev.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

export default app;
