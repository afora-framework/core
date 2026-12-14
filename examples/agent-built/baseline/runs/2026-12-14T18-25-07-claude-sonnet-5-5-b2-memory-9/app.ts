import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

const app = new Hono();

type Bytes = Uint8Array<ArrayBuffer>;

// ---------- problems ----------
class HttpError extends Error {
	constructor(
		public status: 400 | 401 | 403 | 404 | 409 | 422,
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

// ---------- crypto helpers ----------
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function utf8(s: string): Bytes {
	const e = enc.encode(s);
	const out = new Uint8Array(new ArrayBuffer(e.length));
	out.set(e);
	return out;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", utf8(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signJwt(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), utf8(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyJwt(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), b64urlDecode(s), utf8(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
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
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

// ---------- store ----------
interface OrganizerRec {
	id: string;
	name: string;
	email: string;
	salt: Bytes;
	hash: string;
}
interface EventRec {
	id: string;
	organizerId: string;
	title: string;
	slug: string;
	capacity: number;
}
interface TicketRec {
	id: string;
	eventId: string;
	buyerEmail: string;
}

const organizers = new Map<string, OrganizerRec>();
const organizersByEmail = new Map<string, OrganizerRec>();
const events = new Map<string, EventRec>();
const eventSlugs = new Set<string>();
const tickets = new Map<string, TicketRec[]>();

const publicOrganizer = (o: OrganizerRec) => ({ id: o.id, name: o.name, email: o.email });

// ---------- schemas ----------
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const organizerSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const sessionSchema = z.strictObject({ email, password: z.string().max(1000) });
const title = z.string().trim().min(1).max(200);
const capacity = z.number().int().min(1);
const eventSchema = z.strictObject({
	title,
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only").max(200),
	capacity,
});
const patchSchema = z.strictObject({ title: title.optional(), capacity: capacity.optional() });
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Invalid input", "body is not valid JSON");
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

async function auth(c: Context): Promise<OrganizerRec> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)\s*$/i.exec(h) : null;
	if (!m) throw new HttpError(401, "Unauthenticated", "a bearer token is required");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthenticated", "invalid or expired token");
	return org;
}

function ownedEvent(id: string, org: OrganizerRec): EventRec {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not found", "no such event");
	return ev;
}

// ---------- routes ----------
app.post("/api/organizers", async (c) => {
	const body = await parse(c, organizerSchema);
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await hashPassword(body.password, salt);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "email already taken");
	const org: OrganizerRec = { id: crypto.randomUUID(), name: body.name, email: body.email, salt, hash };
	organizers.set(org.id, org);
	organizersByEmail.set(org.email, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, sessionSchema);
	const org = organizersByEmail.get(body.email);
	const salt = org ? org.salt : new Uint8Array(new ArrayBuffer(16));
	const hash = await hashPassword(body.password, salt);
	if (!org || !safeEqual(hash, org.hash)) throw new HttpError(401, "Unauthorized", "invalid email or password");
	const token = await signJwt(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await auth(c);
	const body = await parse(c, eventSchema);
	if (eventSlugs.has(body.slug)) throw new HttpError(409, "Conflict", "slug already taken");
	const ev: EventRec = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	eventSlugs.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await auth(c);
	return c.json({ event: ownedEvent(c.req.param("id"), org) });
});

app.patch("/api/events/:id", async (c) => {
	const org = await auth(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not found", "no such event");
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new HttpError(422, "Sold out", "the event is sold out");
	const t: TicketRec = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found", "no such route"));
app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	console.error(err);
	return problem(500, "Internal error");
});

export default app;
