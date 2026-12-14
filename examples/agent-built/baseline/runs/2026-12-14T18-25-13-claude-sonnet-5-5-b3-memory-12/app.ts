import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

const app = new Hono();

// ---------- problem responses ----------
const TITLES: Record<number, string> = {
	400: "Bad Request",
	401: "Unauthorized",
	404: "Not Found",
	409: "Conflict",
	422: "Unprocessable Entity",
	500: "Internal Server Error",
};

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title: TITLES[status] ?? "Error",
		status,
	};
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, {
		"content-type": "application/problem+json",
	});
}

// ---------- storage ----------
type Bytes = Uint8Array<ArrayBuffer>;
type Organizer = { id: string; name: string; email: string; createdAt: string };
type Event = {
	id: string;
	organizerId: string;
	title: string;
	slug: string;
	capacity: number;
	createdAt: string;
};
type Ticket = { id: string; eventId: string; buyerEmail: string; createdAt: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Bytes; hash: Bytes }>(); // by organizer id
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Map<string, string>();
const ticketCount = new Map<string, number>();
const tickets = new Map<string, Ticket>();

// ---------- crypto helpers ----------
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes | null {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	try {
		const bin = atob(p);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	} catch {
		return null;
	}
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
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	const hb = unb64url(h);
	const pb = unb64url(p);
	const sb = unb64url(s);
	if (!hb || !pb || !sb) return null;
	try {
		const header = JSON.parse(new TextDecoder().decode(hb));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), sb, enc.encode(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(pb));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(password: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256);
	return new Uint8Array(bits);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}

const DUMMY_SALT: Bytes = new Uint8Array(16);

// ---------- validation ----------
const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.object({
	email: emailSchema,
	password: z.string().min(1).max(128),
});
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z
		.string()
		.min(1)
		.max(100)
		.regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false };
	}
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
	const r = schema.safeParse(raw);
	return r.success ? { ok: true, data: r.data } : { ok: false };
}

// ---------- auth ----------
async function authenticate(c: Context): Promise<string | null> {
	const h = c.req.header("authorization");
	if (!h) return null;
	const m = /^Bearer +(\S+)$/i.exec(h);
	if (!m) return null;
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) return null;
	return sub;
}

function eventView(e: Event) {
	return { ...e, ticketsSold: ticketCount.get(e.id) ?? 0 };
}

// ---------- routes ----------
app.post("/api/organizers", async (c) => {
	const body = await readBody(c, signupSchema);
	if (!body.ok) return problem(c, 400, "Invalid body");
	const { name, email, password } = body.data;
	if (organizerByEmail.has(email)) return problem(c, 409, "Email is already taken");
	const salt: Bytes = crypto.getRandomValues(new Uint8Array(16));
	const hash = await derive(password, salt);
	if (organizerByEmail.has(email)) return problem(c, 409, "Email is already taken");
	const organizer: Organizer = {
		id: crypto.randomUUID(),
		name,
		email,
		createdAt: new Date().toISOString(),
	};
	organizers.set(organizer.id, organizer);
	organizerByEmail.set(email, organizer.id);
	credentials.set(organizer.id, { salt, hash });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await readBody(c, loginSchema);
	if (!body.ok) return problem(c, 400, "Invalid body");
	const { email, password } = body.data;
	const id = organizerByEmail.get(email);
	const cred = id ? credentials.get(id) : undefined;
	if (!id || !cred) {
		await derive(password, DUMMY_SALT);
		return problem(c, 401, "Invalid email or password");
	}
	const hash = await derive(password, cred.salt);
	if (!equal(hash, cred.hash)) return problem(c, 401, "Invalid email or password");
	const token = await signToken(id);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const owner = await authenticate(c);
	if (!owner) return problem(c, 401, "Authentication required");
	const body = await readBody(c, eventSchema);
	if (!body.ok) return problem(c, 400, "Invalid body");
	const { title, slug, capacity } = body.data;
	if (eventBySlug.has(slug)) return problem(c, 409, "Slug is already taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: owner,
		title,
		slug,
		capacity,
		createdAt: new Date().toISOString(),
	};
	events.set(event.id, event);
	eventBySlug.set(slug, event.id);
	ticketCount.set(event.id, 0);
	return c.json({ event: eventView(event) }, 201);
});

app.get("/api/events/:id", async (c) => {
	const owner = await authenticate(c);
	if (!owner) return problem(c, 401, "Authentication required");
	const event = events.get(c.req.param("id"));
	if (!event || event.organizerId !== owner) return problem(c, 404, "Event not found");
	return c.json({ event: eventView(event) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const owner = await authenticate(c);
	if (!owner) return problem(c, 401, "Authentication required");
	const event = events.get(c.req.param("id"));
	if (!event || event.organizerId !== owner) return problem(c, 404, "Event not found");
	const body = await readBody(c, patchSchema);
	if (!body.ok) return problem(c, 400, "Invalid body");
	if (body.data.title !== undefined) event.title = body.data.title;
	if (body.data.capacity !== undefined) event.capacity = body.data.capacity;
	return c.json({ event: eventView(event) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await readBody(c, ticketSchema);
	if (!body.ok) return problem(c, 400, "Invalid body");
	const event = events.get(c.req.param("eventId"));
	if (!event) return problem(c, 404, "Event not found");
	const sold = ticketCount.get(event.id) ?? 0;
	if (sold >= event.capacity) return problem(c, 422, "Event is sold out");
	const ticket: Ticket = {
		id: crypto.randomUUID(),
		eventId: event.id,
		buyerEmail: body.data.buyerEmail,
		createdAt: new Date().toISOString(),
	};
	tickets.set(ticket.id, ticket);
	ticketCount.set(event.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Route not found"));
app.onError((_err, c) => problem(c, 500, "Unexpected error"));

export default app;
