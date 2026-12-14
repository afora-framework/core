import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type OrganizerRec = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, OrganizerRec>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventsBySlug = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

function utf8(s: string): Bytes {
	const src = enc.encode(s);
	const out = new Uint8Array(new ArrayBuffer(src.length));
	out.set(src);
	return out;
}

// ---------- errors ----------
class HttpError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(status: number, title: string, detail?: string) {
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

// ---------- crypto ----------
function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Bytes {
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
	const bin = atob(p);
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify") {
	return crypto.subtle.importKey("raw", utf8(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), utf8(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), fromB64url(s), utf8(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (typeof payload.nbf === "number" && payload.nbf > now) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function hashPassword(password: string, salt: Bytes): Promise<string> {
	const key = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 10000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const email = z.string().trim().max(254).email();

const organizerSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const sessionSchema = z.strictObject({
	email: z.string(),
	password: z.string(),
});
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const eventPatchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Invalid input", "Body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new HttpError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

// ---------- auth ----------
async function authenticate(c: Context): Promise<string> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new HttpError(401, "Unauthorized", "Missing or malformed bearer token");
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) throw new HttpError(401, "Unauthorized", "Invalid or expired token");
	return sub;
}

function publicOrganizer(o: OrganizerRec): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

function ownedEvent(id: string, orgId: string): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== orgId) throw new HttpError(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, organizerSchema);
	const em = body.email.toLowerCase();
	if (organizersByEmail.has(em)) throw new HttpError(409, "Conflict", "Email already taken");
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const rec: OrganizerRec = {
		id: crypto.randomUUID(),
		name: body.name,
		email: em,
		salt: b64url(salt),
		hash: await hashPassword(body.password, salt),
	};
	if (organizersByEmail.has(em)) throw new HttpError(409, "Conflict", "Email already taken");
	organizers.set(rec.id, rec);
	organizersByEmail.set(em, rec.id);
	return c.json({ organizer: publicOrganizer(rec) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, sessionSchema);
	const id = organizersByEmail.get(body.email.trim().toLowerCase());
	const rec = id ? organizers.get(id) : undefined;
	const salt = rec ? fromB64url(rec.salt) : new Uint8Array(new ArrayBuffer(16));
	const h = await hashPassword(body.password, salt);
	if (!rec || !safeEqual(h, rec.hash)) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: publicOrganizer(rec), token: await signToken(rec.id) }, 200);
});

app.post("/api/events", async (c) => {
	const orgId = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (eventsBySlug.has(body.slug)) throw new HttpError(409, "Conflict", "Slug already taken");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: orgId,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	eventsBySlug.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const orgId = await authenticate(c);
	return c.json({ event: ownedEvent(c.req.param("id"), orgId) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const orgId = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), orgId);
	const body = await parse(c, eventPatchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not found", "No such event");
	const body = await parse(c, ticketSchema);
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new HttpError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail.toLowerCase() };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal server error");
});

export default app;
