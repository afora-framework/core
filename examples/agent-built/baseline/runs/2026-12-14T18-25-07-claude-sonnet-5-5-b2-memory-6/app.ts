import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;

// ---------- problems ----------
class HttpError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(_c: Context, status: number, title: string, detail?: string) {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---------- crypto ----------
const enc = new TextEncoder();

function toBytes(s: string): Bytes {
	const u = enc.encode(s);
	const out: Bytes = new Uint8Array(new ArrayBuffer(u.length));
	out.set(u);
	return out;
}

function randomBytes(n: number): Bytes {
	const out: Bytes = new Uint8Array(new ArrayBuffer(n));
	crypto.getRandomValues(out);
	return out;
}

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const p = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
	const out: Bytes = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify") {
	return crypto.subtle.importKey("raw", toBytes(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signJwt(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), toBytes(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyJwt(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), unb64url(s), toBytes(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(unb64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (typeof payload.nbf === "number" && payload.nbf > now) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(pw: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", toBytes(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 50000 }, key, 256);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}

// ---------- store ----------
interface OrganizerRec {
	id: string;
	name: string;
	email: string;
	salt: Bytes;
	hash: Bytes;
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
const slugs = new Set<string>();
const tickets: TicketRec[] = [];

const publicOrganizer = (o: OrganizerRec) => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: EventRec) => ({
	id: e.id,
	organizerId: e.organizerId,
	title: e.title,
	slug: e.slug,
	capacity: e.capacity,
});

// ---------- schemas ----------
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.strictObject({ email, password: z.string().max(1000) });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and hyphens"),
	capacity: z.number().int().min(1).max(1_000_000_000),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(1_000_000_000).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		const text = await c.req.text();
		raw = JSON.parse(text);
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

async function authenticate(c: Context): Promise<OrganizerRec> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer +(\S+)$/i.exec(h) : null;
	if (!m) throw new HttpError(401, "Unauthenticated", "missing or malformed bearer token");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthenticated", "invalid token");
	return org;
}

function ownedEvent(id: string, org: OrganizerRec): EventRec {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not found", "no such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parseBody(c, signupSchema);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "email is already taken");
	const salt = randomBytes(16);
	const hash = await derive(body.password, salt);
	// re-check after the await to stay race-free
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "email is already taken");
	const rec: OrganizerRec = { id: crypto.randomUUID(), name: body.name, email: body.email, salt, hash };
	organizers.set(rec.id, rec);
	organizersByEmail.set(rec.email, rec);
	return c.json({ organizer: publicOrganizer(rec) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parseBody(c, loginSchema);
	const org = organizersByEmail.get(body.email);
	const salt = org ? org.salt : randomBytes(16);
	const hash = await derive(body.password, salt);
	if (!org || !equalBytes(hash, org.hash)) throw new HttpError(401, "Unauthenticated", "invalid email or password");
	const token = await signJwt(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parseBody(c, eventSchema);
	if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "slug is already taken");
	const ev: EventRec = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	return c.json({ event: publicEvent(ev) }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	return c.json({ event: publicEvent(ev) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const body = await parseBody(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: publicEvent(ev) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not found", "no such event");
	const body = await parseBody(c, ticketSchema);
	const sold = tickets.reduce((n, t) => (t.eventId === ev.id ? n + 1 : n), 0);
	if (sold >= ev.capacity) throw new HttpError(422, "Sold out", "the event is sold out");
	const t: TicketRec = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(t);
	return c.json({ ticket: { id: t.id, eventId: t.eventId, buyerEmail: t.buyerEmail } }, 201);
});

app.notFound((c) => problem(c, 404, "Not found", "no such route"));
app.onError((err, c) => {
	if (err instanceof HttpError) return problem(c, err.status, err.title, err.detail);
	return problem(c, 500, "Internal server error");
});

export default app;
