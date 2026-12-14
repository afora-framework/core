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

function problem(status: number, title: string, detail?: string) {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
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

function unb64url(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out: Bytes = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function randomBytes(n: number): Bytes {
	const out: Bytes = new Uint8Array(new ArrayBuffer(n));
	crypto.getRandomValues(out);
	return out;
}

function getSecret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(usage: "sign" | "verify") {
	return crypto.subtle.importKey("raw", enc.encode(getSecret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signJwt(sub: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const now = Math.floor(Date.now() / 1000);
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyJwt(token: string): Promise<string | null> {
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

async function hashPassword(password: string, salt: Bytes): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

// ---------- store ----------
interface Organizer {
	id: string;
	name: string;
	email: string;
}
interface StoredOrganizer extends Organizer {
	salt: Bytes;
	hash: string;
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
const organizersByEmail = new Map<string, StoredOrganizer>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];
const ticketCount = new Map<string, number>();

function publicOrganizer(o: StoredOrganizer): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

// a dummy salt to equalize timing on unknown emails
const dummySalt = randomBytes(16);

// ---------- schemas ----------
const emailSchema = z.string().max(254).trim().toLowerCase().pipe(z.email());

const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.strictObject({
	email: z.string().trim().toLowerCase(),
	password: z.string().max(1000),
});
const slugSchema = z
	.string()
	.min(1)
	.max(200)
	.regex(/^[a-z0-9-]+$/);
const capacitySchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const titleSchema = z.string().trim().min(1).max(300);
const createEventSchema = z.strictObject({
	title: titleSchema,
	slug: slugSchema,
	capacity: capacitySchema,
});
const patchEventSchema = z.strictObject({
	title: titleSchema.optional(),
	capacity: capacitySchema.optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: emailSchema });

async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		const text = await c.req.text();
		raw = JSON.parse(text);
	} catch {
		throw new HttpError(400, "Bad Request", "The body is not valid JSON");
	}
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		throw new HttpError(400, "Bad Request", "The body must be a JSON object");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues
			.map((i) =>
				i.code === "unrecognized_keys"
					? `unknown field(s): ${i.keys.join(", ")}`
					: `${i.path.join(".") || "body"}: invalid value`,
			)
			.join("; ");
		throw new HttpError(400, "Bad Request", detail);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<StoredOrganizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new HttpError(401, "Unauthorized", "A bearer token is required");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new HttpError(401, "Unauthorized", "The token is invalid or expired");
	return org;
}

function ownedEvent(id: string, org: StoredOrganizer): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not Found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});
app.notFound(() => problem(404, "Not Found", "No such route"));

app.post("/api/organizers", async (c) => {
	const body = await parseBody(c, signupSchema);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "The email is taken");
	const salt = randomBytes(16);
	const hash = await hashPassword(body.password, salt);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "The email is taken");
	const org: StoredOrganizer = { id: crypto.randomUUID(), name: body.name, email: body.email, salt, hash };
	organizers.set(org.id, org);
	organizersByEmail.set(org.email, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parseBody(c, loginSchema);
	const org = organizersByEmail.get(body.email);
	const hash = await hashPassword(body.password, org ? org.salt : dummySalt);
	if (!org || !timingSafeEqual(hash, org.hash)) {
		throw new HttpError(401, "Unauthorized", "Unknown email or wrong password");
	}
	const token = await signJwt(org.id);
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parseBody(c, createEventSchema);
	if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "The slug is taken");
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
	return c.json({ event: ownedEvent(c.req.param("id"), org) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const body = await parseBody(c, patchEventSchema);
	if (body.capacity !== undefined && body.capacity < (ticketCount.get(ev.id) ?? 0)) {
		throw new HttpError(422, "Unprocessable Entity", "Capacity is below the number of tickets already sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not Found", "No such event");
	const body = await parseBody(c, ticketSchema);
	const sold = ticketCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new HttpError(422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(ticket);
	ticketCount.set(ev.id, sold + 1);
	return c.json({ ticket }, 201);
});

export default app;
