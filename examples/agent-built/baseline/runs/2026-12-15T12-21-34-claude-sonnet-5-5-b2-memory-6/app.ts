import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Buf = Parameters<SubtleCrypto["verify"]>[2];

type Organizer = { id: string; name: string; email: string };
type EventT = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const secrets = new Map<string, { salt: Uint8Array; hash: Uint8Array }>(); // never serialized
const emailIndex = new Map<string, string>();
const events = new Map<string, EventT>();
const slugIndex = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const enc = new TextEncoder();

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
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail !== undefined) body.detail = detail;
	const headers: Record<string, string> = { "content-type": "application/problem+json" };
	if (status === 401) headers["www-authenticate"] = "Bearer";
	return new Response(JSON.stringify(body), { status, headers });
}

// ---------- crypto ----------
function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	const secret = process.env.JWT_SECRET;
	if (!secret) throw new Error("JWT_SECRET is not set");
	return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signJwt(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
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
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify(
			"HMAC",
			await hmacKey("verify"),
			fromB64url(s) as unknown as Buf,
			enc.encode(`${h}.${p}`),
		);
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Math.floor(Date.now() / 1000)) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(password: string, salt: Uint8Array): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: salt as unknown as Buf, iterations: 60000 },
		key,
		256,
	);
	return new Uint8Array(bits);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}

// ---------- schemas ----------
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
	email: z.email().max(320),
	password,
});
const loginSchema = z.strictObject({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(300),
	slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only"),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(300).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.email().max(320) });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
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

async function authenticate(c: Context): Promise<string> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) throw new Problem(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyJwt(m[1]!);
	if (!sub || !organizers.has(sub)) throw new Problem(401, "Unauthenticated", "The token is invalid or expired");
	return sub;
}

function ownedEvent(id: string, organizerId: string): EventT {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== organizerId) throw new Problem(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const email = body.email.toLowerCase();
	if (emailIndex.has(email)) throw new Problem(409, "Conflict", "The email is already taken");
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await derive(body.password, salt);
	if (emailIndex.has(email)) throw new Problem(409, "Conflict", "The email is already taken");
	const organizer: Organizer = { id: crypto.randomUUID(), name: body.name, email };
	organizers.set(organizer.id, organizer);
	emailIndex.set(email, organizer.id);
	secrets.set(organizer.id, { salt, hash });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = emailIndex.get(body.email.toLowerCase());
	const sec = id ? secrets.get(id) : undefined;
	const fallbackSalt = new Uint8Array(16);
	const hash = await derive(body.password, sec ? sec.salt : fallbackSalt);
	if (!id || !sec || !equalBytes(hash, sec.hash)) {
		throw new Problem(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const token = await signJwt(id);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const orgId = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugIndex.has(body.slug)) throw new Problem(409, "Conflict", "The slug is already taken");
	const event: EventT = {
		id: crypto.randomUUID(),
		organizerId: orgId,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	slugIndex.add(event.slug);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
	const orgId = await authenticate(c);
	return c.json({ event: ownedEvent(c.req.param("id"), orgId) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const orgId = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), orgId);
	const body = await parse(c, patchSchema);
	if (body.capacity !== undefined && body.capacity < (soldCount.get(ev.id) ?? 0)) {
		throw new Problem(422, "Unprocessable", "The capacity is below the number of tickets already sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new Problem(404, "Not found", "No such event");
	const sold = soldCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new Problem(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.set(ticket.id, ticket);
	soldCount.set(ev.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound(() => problemResponse(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof Problem) return problemResponse(err.status, err.title, err.detail);
	const status = (err as { status?: unknown }).status;
	if (typeof status === "number" && status >= 400 && status < 500) {
		return problemResponse(status, "Bad request", err.message);
	}
	return problemResponse(500, "Internal error");
});

export default app;
