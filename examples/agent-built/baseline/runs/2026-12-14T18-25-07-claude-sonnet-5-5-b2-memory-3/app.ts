import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;

// ---------- problems ----------
class Problem extends Error {
	constructor(
		public status: 400 | 401 | 404 | 409 | 422 | 500,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problemResponse(p: Problem): Response {
	const body: Record<string, unknown> = {
		type: "about:blank",
		title: p.title,
		status: p.status,
	};
	if (p.detail !== undefined) body.detail = p.detail;
	return new Response(JSON.stringify(body), {
		status: p.status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---------- crypto ----------
const enc = new TextEncoder();

function b64urlFromBytes(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64url(s: string): Bytes {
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

function getSecret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", utf8(getSecret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64urlFromBytes(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64urlFromBytes(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), utf8(data)));
	return `${data}.${b64urlFromBytes(sig)}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(bytesFromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), bytesFromB64url(s), utf8(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(bytesFromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (typeof payload.nbf === "number" && payload.nbf > now) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(password: string, salt: Bytes): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}

// ---------- store ----------
interface Organizer {
	id: string;
	name: string;
	email: string;
}
interface StoredOrganizer extends Organizer {
	salt: Bytes;
	hash: Uint8Array;
}
interface Event {
	id: string;
	organizerId: string;
	title: string;
	slug: string;
	capacity: number;
}
interface Ticket {
	id: string;
	eventId: string;
	buyerEmail: string;
}

const organizers = new Map<string, StoredOrganizer>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];
const ticketCount = new Map<string, number>();

function publicOrganizer(o: StoredOrganizer): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

// ---------- schemas ----------
const emailSchema = z.string().max(320).email();

const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.strictObject({
	email: z.string(),
	password: z.string(),
});
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({
	buyerEmail: emailSchema,
});

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new Problem(400, "Invalid input", "the body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new Problem(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<StoredOrganizer> {
	const header = c.req.header("authorization");
	const m = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
	if (!m) throw new Problem(401, "Unauthorized", "a bearer token is required");
	const sub = await verifyToken(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new Problem(401, "Unauthorized", "the token is invalid or expired");
	return org;
}

function ownedEvent(id: string, org: StoredOrganizer): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new Problem(404, "Not found", "no such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const key = body.email.toLowerCase();
	if (organizersByEmail.has(key)) throw new Problem(409, "Conflict", "the email is taken");
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await derive(body.password, salt);
	if (organizersByEmail.has(key)) throw new Problem(409, "Conflict", "the email is taken");
	const org: StoredOrganizer = { id: crypto.randomUUID(), name: body.name, email: body.email, salt, hash };
	organizers.set(org.id, org);
	organizersByEmail.set(key, org.id);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizersByEmail.get(body.email.toLowerCase());
	const org = id ? organizers.get(id) : undefined;
	const salt = org ? org.salt : new Uint8Array(new ArrayBuffer(16));
	const hash = await derive(body.password, salt);
	if (!org || !equalBytes(hash, org.hash)) {
		throw new Problem(401, "Unauthorized", "unknown email or wrong password");
	}
	const token = await signToken(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new Problem(409, "Conflict", "the slug is taken");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new Problem(404, "Not found", "no such event");
	const body = await parse(c, ticketSchema);
	const sold = ticketCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new Problem(422, "Sold out", "the event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(ticket);
	ticketCount.set(ev.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound(() => problemResponse(new Problem(404, "Not found", "no such route")));

app.onError((err) => {
	if (err instanceof Problem) return problemResponse(err);
	return problemResponse(new Problem(500, "Internal server error"));
});

export default app;
