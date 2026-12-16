import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;
type Organizer = { id: string; name: string; email: string };
type Stored = { organizer: Organizer; salt: Bytes; hash: Bytes };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizersById = new Map<string, Stored>();
const organizersByEmail = new Map<string, Stored>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

class HttpError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

// ---------- crypto ----------
async function pbkdf2(password: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 50000 },
		key,
		256,
	);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a[i]! ^ b[i]!;
	return r === 0;
}

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes {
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

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), unb64url(s), enc.encode(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(unb64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function authenticate(c: Context): Promise<Organizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer +(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new HttpError(401, "Unauthorized", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	const org = sub ? organizersById.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthorized", "Invalid or expired token");
	return org.organizer;
}

// ---------- validation ----------
async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let json: unknown;
	try {
		const text = await c.req.text();
		json = JSON.parse(text);
	} catch {
		throw new HttpError(400, "Bad Request", "The body is not valid JSON");
	}
	const r = schema.safeParse(json);
	if (!r.success) {
		throw new HttpError(
			400,
			"Bad Request",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "must contain a lowercase letter")
	.regex(/[A-Z]/, "must contain an uppercase letter")
	.regex(/[0-9]/, "must contain a digit")
	.regex(/[^A-Za-z0-9]/, "must contain a symbol");

const email = z.string().trim().toLowerCase().pipe(z.email());
const capacity = z.number().int().min(1);

const signupSchema = z.strictObject({ name: z.string().trim().min(1), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity,
});
const patchSchema = z.strictObject({ title: z.string().trim().min(1).optional(), capacity: capacity.optional() });
const ticketSchema = z.strictObject({ buyerEmail: email });

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "The email is taken");
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await pbkdf2(body.password, salt);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "The email is taken");
	const organizer: Organizer = { id: crypto.randomUUID(), name: body.name, email: body.email };
	const stored: Stored = { organizer, salt, hash };
	organizersById.set(organizer.id, stored);
	organizersByEmail.set(organizer.email, stored);
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const stored = organizersByEmail.get(body.email.trim().toLowerCase());
	const salt = stored?.salt ?? new Uint8Array(16);
	const hash = await pbkdf2(body.password, salt);
	if (!stored || !equalBytes(hash, stored.hash)) {
		throw new HttpError(401, "Unauthorized", "Unknown email or wrong password");
	}
	const token = await signToken(stored.organizer.id);
	return c.json({ organizer: stored.organizer, token }, 200);
});

app.post("/api/events", async (c) => {
	const me = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "The slug is taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: me.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

async function ownedEvent(c: Context): Promise<Event> {
	const me = await authenticate(c);
	const ev = events.get(c.req.param("id") ?? "");
	if (!ev || ev.organizerId !== me.id) throw new HttpError(404, "Not Found", "No such event");
	return ev;
}

app.get("/api/events/:id", async (c) => {
	const ev = await ownedEvent(c);
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const ev = await ownedEvent(c);
	const body = await parse(c, patchSchema);
	if (body.capacity !== undefined && body.capacity < (tickets.get(ev.id)?.length ?? 0)) {
		throw new HttpError(422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) throw new HttpError(404, "Not Found", "No such event");
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new HttpError(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});

export default app;
