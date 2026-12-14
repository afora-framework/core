import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const hashes = new Map<string, string>(); // organizer id -> salt:hash (never exposed)
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugIndex = new Set<string>();
const tickets = new Map<string, Ticket[]>();

class HttpError extends Error {
	status: number;
	title: string;
	detail: string | undefined;
	constructor(status: number, title: string, detail?: string) {
		super(title);
		this.status = status;
		this.title = title;
		this.detail = detail;
	}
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

// ---------- passwords ----------
function hashPassword(pw: string): string {
	const salt = randomBytes(16);
	const h = scryptSync(pw, salt, 32);
	return `${salt.toString("hex")}:${h.toString("hex")}`;
}
function checkPassword(pw: string, stored: string): boolean {
	const [saltHex = "", hashHex = ""] = stored.split(":");
	const expected = Buffer.from(hashHex, "hex");
	const actual = scryptSync(pw, Buffer.from(saltHex, "hex"), 32);
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}
const DUMMY_HASH = hashPassword("Dummy-Password-1");

// ---------- JWT (HS256) ----------
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}
function signToken(sub: string): string {
	const now = Math.floor(Date.now() / 1000);
	const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64url(JSON.stringify({ sub, iat: now, exp: now + 3600 }));
	const sig = createHmac("sha256", secret()).update(`${head}.${payload}`).digest();
	return `${head}.${payload}.${b64url(sig)}`;
}
function verifyToken(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const h = parts[0] ?? "";
	const p = parts[1] ?? "";
	const s = parts[2] ?? "";
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
		if (!header || header.alg !== "HS256") return null;
		const expected = createHmac("sha256", secret()).update(`${h}.${p}`).digest();
		const given = Buffer.from(s, "base64url");
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
		const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
		if (!payload || typeof payload.sub !== "string") return null;
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (typeof payload.nbf === "number" && payload.nbf > now) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

function authenticate(c: Context): Organizer {
	const header = c.req.header("authorization");
	const m = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
	const tok = m?.[1];
	if (!tok) throw new HttpError(401, "Unauthorized", "A bearer token is required");
	const sub = verifyToken(tok);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthorized", "Invalid or expired token");
	return org;
}

// ---------- schemas ----------
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: z.email(),
	password: passwordSchema,
});
const loginSchema = z.strictObject({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.email() });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Bad Request", "Body must be valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new HttpError(
			400,
			"Bad Request",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

function ownedEvent(c: Context, org: Organizer): Event {
	const ev = events.get(c.req.param("id") ?? "");
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not Found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const key = body.email.toLowerCase();
	if (emailIndex.has(key)) throw new HttpError(409, "Conflict", "Email is already taken");
	const org: Organizer = { id: randomUUID(), name: body.name, email: body.email };
	organizers.set(org.id, org);
	hashes.set(org.id, hashPassword(body.password));
	emailIndex.set(key, org.id);
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = emailIndex.get(body.email.toLowerCase());
	const stored = id ? hashes.get(id) : undefined;
	const ok = checkPassword(body.password, stored ?? DUMMY_HASH);
	const org = id ? organizers.get(id) : undefined;
	if (!stored || !ok || !org) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: org, token: signToken(org.id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugIndex.has(body.slug)) throw new HttpError(409, "Conflict", "Slug is already taken");
	const ev: Event = {
		id: randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	slugIndex.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", (c) => {
	const org = authenticate(c);
	return c.json({ event: ownedEvent(c, org) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = authenticate(c);
	const ev = ownedEvent(c, org);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) throw new HttpError(404, "Not Found", "No such event");
	const body = await parse(c, ticketSchema);
	const list = tickets.get(ev.id) ?? [];
	if (list.length >= ev.capacity) throw new HttpError(422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(ticket);
	tickets.set(ev.id, list);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});

export default app;
