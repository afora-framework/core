import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

const enc = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

// ---------- problems ----------
class Problem extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problemResponse(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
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
	const p = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data));
	return `${data}.${b64url(new Uint8Array(sig))}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify(
			"HMAC",
			await hmacKey("verify"),
			fromB64url(s),
			enc.encode(`${h}.${p}`),
		);
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(password: string, salt: Bytes): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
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
	hash: Uint8Array;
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
const tickets = new Map<string, TicketRec>();
const soldByEvent = new Map<string, number>();

const publicOrganizer = (o: OrganizerRec) => ({ id: o.id, name: o.name, email: o.email });

// ---------- schemas ----------
const email = z.string().trim().min(1).max(254).pipe(z.email());
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");
const capacity = z.number().int().min(1);
const title = z.string().trim().min(1).max(200);

const signupSchema = z.strictObject({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title,
	slug: z.string().regex(/^[a-z0-9-]+$/).max(100),
	capacity,
});
const patchSchema = z.strictObject({ title: title.optional(), capacity: capacity.optional() });
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new Problem(400, "Invalid input", "The body is not valid JSON");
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

async function authenticate(c: Context): Promise<OrganizerRec> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) throw new Problem(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new Problem(401, "Unauthenticated", "The token is invalid or expired");
	return org;
}

function ownedEvent(org: OrganizerRec, id: string): EventRec {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new Problem(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const mail = body.email.toLowerCase();
	if (organizersByEmail.has(mail)) throw new Problem(409, "Conflict", "The email is already taken");
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await derive(body.password, salt);
	if (organizersByEmail.has(mail)) throw new Problem(409, "Conflict", "The email is already taken");
	const org: OrganizerRec = { id: crypto.randomUUID(), name: body.name, email: mail, salt, hash };
	organizers.set(org.id, org);
	organizersByEmail.set(mail, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const org = organizersByEmail.get(body.email.trim().toLowerCase());
	const salt = org ? org.salt : new Uint8Array(new ArrayBuffer(16));
	const hash = await derive(body.password, salt);
	if (!org || !equalBytes(hash, org.hash)) throw new Problem(401, "Unauthenticated", "Invalid email or password");
	return c.json({ organizer: publicOrganizer(org), token: await signToken(org.id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new Problem(409, "Conflict", "The slug is already taken");
	const ev: EventRec = {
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
	return c.json({ event: ownedEvent(org, c.req.param("id")) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(org, c.req.param("id"));
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	const body = await parse(c, ticketSchema);
	if (!ev) throw new Problem(404, "Not found", "No such event");
	const sold = soldByEvent.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new Problem(422, "Sold out", "The event is sold out");
	const t: TicketRec = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail.toLowerCase() };
	tickets.set(t.id, t);
	soldByEvent.set(ev.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problemResponse(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof Problem) return problemResponse(err.status, err.title, err.detail);
	return problemResponse(500, "Internal error");
});

export default app;
