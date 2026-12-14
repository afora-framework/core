import { Hono } from "hono";
import type { Context, Next } from "hono";
import { z } from "zod";
import { randomBytes, scryptSync, timingSafeEqual, createHmac, randomUUID } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Env = { Variables: { organizerId: string } };
type Ctx = Context<Env>;

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const app = new Hono<Env>();

function problem(status: number, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

function json(data: unknown, status: number) {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json" },
	});
}

// ---- JWT ----
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function signToken(sub: string): string {
	const secret = process.env.JWT_SECRET ?? "";
	const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const now = Math.floor(Date.now() / 1000);
	const payload = b64u(JSON.stringify({ sub, iat: now, exp: now + 86400 }));
	const sig = createHmac("sha256", secret).update(`${head}.${payload}`).digest("base64url");
	return `${head}.${payload}.${sig}`;
}

function verifyToken(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	const secret = process.env.JWT_SECRET ?? "";
	const expected = createHmac("sha256", secret).update(`${h}.${p}`).digest();
	const given = Buffer.from(s, "base64url");
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString());
		if (header.alg !== "HS256") return null;
		const payload = JSON.parse(Buffer.from(p, "base64url").toString());
		if (typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

// ---- passwords ----
function hashPassword(password: string, salt: string): string {
	return scryptSync(password, salt, 32).toString("hex");
}

// ---- schemas ----
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1),
	email: z.string().trim().email(),
	password,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: z.string().trim().email() });

async function parse<T>(c: Ctx, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: Event) => ({ ...e });

async function auth(c: Ctx, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	const sub = m ? verifyToken(m[1]!) : null;
	if (!sub || !organizers.has(sub)) {
		return problem(401, "Unauthorized", "Missing or invalid token");
	}
	c.set("organizerId", sub);
	await next();
}

// ---- routes ----
app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if (!p.ok) return p.res;
	const email = p.data.email.toLowerCase();
	if (organizersByEmail.has(email)) return problem(409, "Conflict", "Email already taken");
	const salt = randomBytes(16).toString("hex");
	const o = {
		id: randomUUID(),
		name: p.data.name,
		email,
		salt,
		hash: hashPassword(p.data.password, salt),
	};
	organizers.set(o.id, o);
	organizersByEmail.set(email, o.id);
	return json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if (!p.ok) return p.res;
	const id = organizersByEmail.get(p.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(401, "Unauthorized", "Invalid credentials");
	const given = Buffer.from(hashPassword(p.data.password, o.salt), "hex");
	const stored = Buffer.from(o.hash, "hex");
	if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
		return problem(401, "Unauthorized", "Invalid credentials");
	}
	return json({ organizer: publicOrganizer(o), token: signToken(o.id) }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if (!p.ok) return p.res;
	if (slugs.has(p.data.slug)) return problem(409, "Conflict", "Slug already taken");
	const e: Event = {
		id: randomUUID(),
		organizerId: c.get("organizerId"),
		title: p.data.title,
		slug: p.data.slug,
		capacity: p.data.capacity,
	};
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return json({ event: publicEvent(e) }, 201);
});

function ownEvent(c: Ctx): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	return json({ event: publicEvent(e) }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	const p = await parse(c, patchSchema);
	if (!p.ok) return p.res;
	if (p.data.capacity !== undefined && p.data.capacity < (tickets.get(e.id)?.length ?? 0)) {
		return problem(422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return json({ event: publicEvent(e) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId") ?? "");
	if (!e) return problem(404, "Not Found", "No such event");
	const p = await parse(c, ticketSchema);
	if (!p.ok) return p.res;
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) return problem(422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
	list.push(t);
	return json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not Found"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
