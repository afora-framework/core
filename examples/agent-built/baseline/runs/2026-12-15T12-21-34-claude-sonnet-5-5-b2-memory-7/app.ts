import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Stored = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Stored>();
const organizersByEmail = new Map<string, Stored>();
const events = new Map<string, Event>();
const eventsBySlug = new Map<string, Event>();
const tickets: Ticket[] = [];

// ---------- helpers ----------
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(p);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}
function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}
async function hmacKey(usage: "sign" | "verify") {
	return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}
async function signJwt(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const body = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${head}.${body}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data)));
	return `${data}.${b64url(sig)}`;
}
async function verifyJwt(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify(
			"HMAC",
			await hmacKey("verify"),
			fromB64url(s) as unknown as ArrayBuffer,
			enc.encode(`${h}.${p}`),
		);
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}
async function hashPassword(password: string, salt: Uint8Array): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: salt as unknown as ArrayBuffer, iterations: 100000 },
		key,
		256,
	);
	return b64url(new Uint8Array(bits));
}
function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

class ApiError extends Error {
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
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ApiError(400, "Invalid input", "Body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new ApiError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<Stored> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)\s*$/i.exec(h) : null;
	if (!m) throw new ApiError(401, "Unauthorized", "Missing or malformed bearer token");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Unauthorized", "Invalid or expired token");
	return org;
}

function publicOrganizer(o: Stored): Organizer {
	return { id: o.id, name: o.name, email: o.email };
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
const email = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.strictObject({ name: z.string().trim().min(1), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const createEventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only"),
	capacity: z.number().int().min(1),
});
const patchEventSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.string().trim().pipe(z.email()) });

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const data = await parseBody(c, signupSchema);
	if (organizersByEmail.has(data.email)) throw new ApiError(409, "Conflict", "Email already registered");
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await hashPassword(data.password, salt);
	if (organizersByEmail.has(data.email)) throw new ApiError(409, "Conflict", "Email already registered");
	const org: Stored = {
		id: crypto.randomUUID(),
		name: data.name,
		email: data.email,
		salt: b64url(salt),
		hash,
	};
	organizers.set(org.id, org);
	organizersByEmail.set(org.email, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const data = await parseBody(c, loginSchema);
	const org = organizersByEmail.get(data.email.trim().toLowerCase());
	const salt = org ? fromB64url(org.salt) : new Uint8Array(16);
	const hash = await hashPassword(data.password, salt);
	if (!org || !safeEqual(hash, org.hash)) throw new ApiError(401, "Unauthorized", "Invalid email or password");
	const token = await signJwt(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const data = await parseBody(c, createEventSchema);
	if (eventsBySlug.has(data.slug)) throw new ApiError(409, "Conflict", "Slug already taken");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: data.title,
		slug: data.slug,
		capacity: data.capacity,
	};
	events.set(ev.id, ev);
	eventsBySlug.set(ev.slug, ev);
	return c.json({ event: ev }, 201);
});

async function ownedEvent(c: Context): Promise<Event> {
	const org = await authenticate(c);
	const ev = events.get(c.req.param("id") ?? "");
	if (!ev || ev.organizerId !== org.id) throw new ApiError(404, "Not found", "No such event");
	return ev;
}

app.get("/api/events/:id", async (c) => {
	const ev = await ownedEvent(c);
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const ev = await ownedEvent(c);
	const data = await parseBody(c, patchEventSchema);
	if (data.title !== undefined) ev.title = data.title;
	if (data.capacity !== undefined) ev.capacity = data.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const data = await parseBody(c, ticketSchema);
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const sold = tickets.reduce((n, t) => (t.eventId === ev.id ? n + 1 : n), 0);
	if (sold >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: data.buyerEmail };
	tickets.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not found"));
app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal server error");
});

export default app;
