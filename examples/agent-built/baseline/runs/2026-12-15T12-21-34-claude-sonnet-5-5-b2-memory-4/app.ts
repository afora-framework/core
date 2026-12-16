import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;
type Organizer = { id: string; name: string; email: string };
type EventT = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const organizerByEmail = new Map<string, string>();
const credentials = new Map<string, { salt: Bytes; hash: Bytes }>();
const events = new Map<string, EventT>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

class Problem extends Error {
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

// ---------- crypto helpers ----------

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const p = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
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
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload.exp !== "number" || payload.exp <= now) return null;
		if (typeof payload.nbf === "number" && payload.nbf > now) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(pw: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= (a[i] as number) ^ (b[i] as number);
	return d === 0;
}

// ---------- schemas ----------

const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: z.string().trim().email(),
	password: passwordSchema,
});
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const slugSchema = z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only");
const capacitySchema = z.number().int().min(1);
const createEventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: slugSchema,
	capacity: capacitySchema,
});
const patchEventSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: capacitySchema.optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.string().trim().email() });

async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
	let raw: unknown;
	try {
		raw = JSON.parse(await c.req.text());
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

async function authenticate(c: Context): Promise<Organizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new Problem(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1] as string);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new Problem(401, "Unauthenticated", "The token is invalid or expired");
	return org;
}

function ownedEvent(org: Organizer, id: string): EventT {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new Problem(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parseBody(c, signupSchema);
	const email = body.email.toLowerCase();
	if (organizerByEmail.has(email)) throw new Problem(409, "Conflict", "The email is already taken");
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await derive(body.password, salt);
	if (organizerByEmail.has(email)) throw new Problem(409, "Conflict", "The email is already taken");
	const organizer: Organizer = { id: crypto.randomUUID(), name: body.name, email };
	organizers.set(organizer.id, organizer);
	organizerByEmail.set(email, organizer.id);
	credentials.set(organizer.id, { salt, hash });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parseBody(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const salt = cred?.salt ?? new Uint8Array(16);
	const hash = await derive(body.password, salt);
	if (!id || !cred || !equalBytes(hash, cred.hash)) {
		throw new Problem(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const organizer = organizers.get(id) as Organizer;
	return c.json({ organizer, token: await signToken(id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parseBody(c, createEventSchema);
	if (slugs.has(body.slug)) throw new Problem(409, "Conflict", "The slug is already taken");
	const event: EventT = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return c.json({ event: ownedEvent(org, c.req.param("id")) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(org, c.req.param("id"));
	const body = await parseBody(c, patchEventSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new Problem(404, "Not found", "No such event");
	const body = await parseBody(c, ticketSchema);
	const list = tickets.get(ev.id) as Ticket[];
	if (list.length >= ev.capacity) throw new Problem(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof Problem) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal error");
});

export default app;
