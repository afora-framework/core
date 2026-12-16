import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

const app = new Hono();

// ---------- types & storage ----------
type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Bytes; hash: Bytes }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Set<string>();
const tickets = new Map<string, Ticket[]>();

// ---------- problems ----------
const TITLES: Record<number, string> = {
	400: "Bad Request",
	401: "Unauthorized",
	404: "Not Found",
	409: "Conflict",
	422: "Unprocessable Entity",
	500: "Internal Server Error",
};

class ApiError extends Error {
	status: number;
	constructor(status: number, detail?: string) {
		super(detail);
		this.status = status;
	}
}

function problem(status: number, detail?: string, headers?: Record<string, string>): Response {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title: TITLES[status] ?? "Error",
		status,
	};
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json", ...(headers ?? {}) },
	});
}

// ---------- crypto ----------
const enc = new TextEncoder();

function bytes(n: number): Bytes {
	return new Uint8Array(new ArrayBuffer(n));
}

function utf8(s: string): Bytes {
	const e = enc.encode(s);
	const out = bytes(e.length);
	out.set(e);
	return out;
}

function b64url(data: Uint8Array): string {
	let s = "";
	for (const b of data) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes {
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out = bytes(bin.length);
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

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(utf8(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(utf8(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), utf8(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), unb64url(s), utf8(`${h}.${p}`));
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
	const key = await crypto.subtle.importKey("raw", utf8(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 50000 }, key, 256);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= (a[i] as number) ^ (b[i] as number);
	return d === 0;
}

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);

const email = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email,
	password,
});
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventCreateSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1),
});
const eventPatchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ApiError(400, "Body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		throw new ApiError(400, detail);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<Organizer> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer +(\S+)$/i.exec(h.trim()) : null;
	if (!m) throw new ApiError(401, "Missing or malformed bearer token");
	const sub = await verifyToken(m[1] as string);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Invalid or expired token");
	return org;
}

function ownedEvent(org: Organizer, id: string): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new ApiError(404, "Event not found");
	return ev;
}

// ---------- routes ----------
app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizerByEmail.has(body.email)) throw new ApiError(409, "Email already registered");
	const salt = crypto.getRandomValues(bytes(16));
	const id = crypto.randomUUID();
	const org: Organizer = { id, name: body.name, email: body.email };
	organizerByEmail.set(body.email, id); // reserve before awaiting
	const hash = await derive(body.password, salt);
	organizers.set(id, org);
	credentials.set(id, { salt, hash });
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const salt = cred?.salt ?? bytes(16);
	const hash = await derive(body.password, salt);
	if (!id || !cred || !equalBytes(hash, cred.hash)) throw new ApiError(401, "Invalid email or password");
	const org = organizers.get(id) as Organizer;
	return c.json({ organizer: org, token: await signToken(id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parse(c, eventCreateSchema);
	if (eventBySlug.has(body.slug)) throw new ApiError(409, "Slug already in use");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	eventBySlug.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return c.json({ event: ownedEvent(org, c.req.param("id")) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(org, c.req.param("id"));
	const body = await parse(c, eventPatchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Event not found");
	const list = tickets.get(ev.id) as Ticket[];
	if (list.length >= ev.capacity) throw new ApiError(422, "Event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Route not found"));

app.onError((err) => {
	if (err instanceof ApiError) {
		return problem(err.status, err.message || undefined, err.status === 401 ? { "www-authenticate": "Bearer" } : undefined);
	}
	const status = (err as { status?: unknown }).status;
	if (typeof status === "number" && status >= 400 && status < 500) return problem(status, err.message);
	return problem(500, "Unexpected error");
});

export default app;
