import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

class ApiError extends Error {
	constructor(
		public status: 400 | 401 | 404 | 409 | 422 | 500,
		public title: string,
		detail?: string,
	) {
		super(detail ?? title);
	}
}

const enc = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

// ---------- encoding helpers ----------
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

// ---------- JWT ----------
function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new ApiError(500, "Server misconfigured");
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
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > now)) return null;
		return payload.sub;
	} catch (e) {
		if (e instanceof ApiError) throw e;
		return null;
	}
}

// ---------- passwords ----------
async function derive(password: string, salt: Bytes): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 60000, hash: "SHA-256" }, key, 256);
	return new Uint8Array(bits);
}
async function hashPassword(password: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	return `${b64url(salt)}.${b64url(await derive(password, salt))}`;
}
async function checkPassword(password: string, stored: string): Promise<boolean> {
	const [s, h] = stored.split(".") as [string, string];
	const got = await derive(password, unb64url(s));
	const want = unb64url(h);
	let diff = got.length ^ want.length;
	for (let i = 0; i < got.length; i++) diff |= got[i]! ^ (want[i] ?? 0);
	return diff === 0;
}
const DUMMY_HASH = hashPassword("Dummy-Password-1!");

// ---------- data ----------
interface Organizer {
	id: string;
	name: string;
	email: string;
}
interface EventT {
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
const organizers = new Map<string, Organizer>();
const organizerByEmail = new Map<string, string>();
const hashes = new Map<string, string>();
const events = new Map<string, EventT>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];

// ---------- schemas ----------
const email = z.string().trim().min(1).max(320).pipe(z.email());
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "must contain a lowercase letter")
	.regex(/[A-Z]/, "must contain an uppercase letter")
	.regex(/[0-9]/, "must contain a digit")
	.regex(/[^a-zA-Z0-9]/, "must contain a symbol");
const capacity = z.number().int().min(1);
const title = z.string().trim().min(1).max(200);

const signupSchema = z.strictObject({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title,
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only").min(1).max(200),
	capacity,
});
const patchSchema = z.strictObject({ title: title.optional(), capacity: capacity.optional() });
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let data: unknown;
	try {
		const text = await c.req.text();
		data = JSON.parse(text);
	} catch {
		throw new ApiError(400, "Invalid input", "The body is not valid JSON");
	}
	const r = schema.safeParse(data);
	if (!r.success) {
		throw new ApiError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<Organizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)\s*$/i.exec(h) : null;
	if (!m) throw new ApiError(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Unauthenticated", "The token is invalid or expired");
	return org;
}

function ownedEvent(org: Organizer, id: string): EventT {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new ApiError(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const key = body.email.toLowerCase();
	if (organizerByEmail.has(key)) throw new ApiError(409, "Conflict", "The email is already taken");
	const org: Organizer = { id: crypto.randomUUID(), name: body.name, email: body.email };
	organizers.set(org.id, org);
	organizerByEmail.set(key, org.id);
	hashes.set(org.id, await hashPassword(body.password));
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const org = id ? organizers.get(id) : undefined;
	const stored = id ? hashes.get(id) : undefined;
	const ok = await checkPassword(body.password, stored ?? (await DUMMY_HASH));
	if (!org || !stored || !ok) throw new ApiError(401, "Unauthenticated", "Wrong email or password");
	return c.json({ organizer: org, token: await signToken(org.id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new ApiError(409, "Conflict", "The slug is already taken");
	const ev: EventT = {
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
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const sold = tickets.filter((t) => t.eventId === ev.id).length;
	if (sold >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(t);
	return c.json({ ticket: t }, 201);
});

function problem(status: number, title: string, detail?: string): Response {
	return new Response(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

app.notFound(() => problem(404, "Not found", "No such route"));
app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.status === 500 ? undefined : err.message);
	return problem(500, "Internal error");
});

export default app;
