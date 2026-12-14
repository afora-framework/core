import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;
type Organizer = { id: string; name: string; email: string; passwordHash: string; salt: string };
type EventT = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const organizersByEmail = new Map<string, Organizer>();
const events = new Map<string, EventT>();
const eventSlugs = new Set<string>();
const tickets: Ticket[] = [];
const ticketCount = new Map<string, number>();

// ---------- helpers ----------
class HttpError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const enc = new TextEncoder();

function utf8(s: string): Bytes {
	const src = enc.encode(s);
	const out: Bytes = new Uint8Array(new ArrayBuffer(src.length));
	out.set(src);
	return out;
}

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out: Bytes = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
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

async function hashPassword(pw: string, salt: Bytes): Promise<string> {
	const key = await crypto.subtle.importKey("raw", utf8(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 50000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: EventT) => ({
	id: e.id,
	organizerId: e.organizerId,
	title: e.title,
	slug: e.slug,
	capacity: e.capacity,
});

async function readBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
	let raw: unknown;
	try {
		const text = await c.req.text();
		raw = JSON.parse(text);
	} catch {
		throw new HttpError(400, "Invalid input", "The body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		throw new HttpError(400, "Invalid input", detail);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<Organizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new HttpError(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthenticated", "The token is invalid or expired");
	return org;
}

function ownedEvent(id: string, org: Organizer): EventT {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not found", "No such event");
	return ev;
}

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "must contain a lowercase letter")
	.regex(/[A-Z]/, "must contain an uppercase letter")
	.regex(/[0-9]/, "must contain a digit")
	.regex(/[^a-zA-Z0-9]/, "must contain a symbol");

const email = z.string().trim().max(254).email();

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.strictObject({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(300),
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only").max(200),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(300).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await readBody(c, signupSchema);
	const em = body.email.toLowerCase();
	if (organizersByEmail.has(em)) throw new HttpError(409, "Conflict", "The email is already taken");
	const salt: Bytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const passwordHash = await hashPassword(body.password, salt);
	if (organizersByEmail.has(em)) throw new HttpError(409, "Conflict", "The email is already taken");
	const org: Organizer = { id: crypto.randomUUID(), name: body.name, email: em, passwordHash, salt: b64url(salt) };
	organizers.set(org.id, org);
	organizersByEmail.set(em, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await readBody(c, loginSchema);
	const org = organizersByEmail.get(body.email.trim().toLowerCase());
	const salt: Bytes = org ? b64urlDecode(org.salt) : new Uint8Array(new ArrayBuffer(16));
	const hash = await hashPassword(body.password, salt);
	if (!org || !timingSafeEqual(hash, org.passwordHash)) {
		throw new HttpError(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const token = await signJwt(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await readBody(c, eventSchema);
	if (eventSlugs.has(body.slug)) throw new HttpError(409, "Conflict", "The slug is already taken");
	const ev: EventT = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	eventSlugs.add(ev.slug);
	return c.json({ event: publicEvent(ev) }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return c.json({ event: publicEvent(ownedEvent(c.req.param("id"), org)) });
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const body = await readBody(c, patchSchema);
	if (body.capacity !== undefined && body.capacity < (ticketCount.get(ev.id) ?? 0)) {
		throw new HttpError(422, "Unprocessable", "Capacity is below the number of tickets already sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: publicEvent(ev) });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await readBody(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not found", "No such event");
	const sold = ticketCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new HttpError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(t);
	ticketCount.set(ev.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal error");
});

export default app;
