import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

// ---------- helpers ----------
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
	const body: Record<string, unknown> = {
		type: "about:blank",
		title,
		status,
	};
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json" },
	});
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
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
	return crypto.subtle.importKey(
		"raw",
		enc.encode(secret()),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

async function signJwt(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(
		enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })),
	);
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(
		await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data)),
	);
	return `${data}.${b64url(sig)}`;
}

async function verifyJwt(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify(
			"HMAC",
			await hmacKey("verify"),
			b64urlDecode(s),
			enc.encode(`${h}.${p}`),
		);
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000)
			return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function hashPassword(
	password: string,
	salt: Uint8Array<ArrayBuffer>,
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 20000 },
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

// ---------- schemas ----------
const email = z
	.string()
	.trim()
	.toLowerCase()
	.max(254)
	.regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "invalid email");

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

const loginSchema = z.strictObject({
	email,
	password: z.string().max(1000),
});

const title = z.string().trim().min(1).max(300);
const capacity = z.number().int().min(1).max(1_000_000_000);

const eventSchema = z.strictObject({
	title,
	slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "invalid slug").max(200),
	capacity,
});

const patchSchema = z.strictObject({
	title: title.optional(),
	capacity: capacity.optional(),
});

const ticketSchema = z.strictObject({ buyerEmail: email });

async function parseBody<T extends z.ZodType>(
	c: Context,
	schema: T,
): Promise<z.infer<T>> {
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
			r.error.issues
				.map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
				.join("; "),
		);
	}
	return r.data;
}

// ---------- store ----------
interface OrganizerRec {
	id: string;
	name: string;
	email: string;
	salt: Uint8Array<ArrayBuffer>;
	passwordHash: string;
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
const ticketCount = new Map<string, number>();

function publicOrganizer(o: OrganizerRec) {
	return { id: o.id, name: o.name, email: o.email };
}

async function authenticate(c: Context): Promise<OrganizerRec> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) throw new ApiError(401, "Unauthenticated", "Missing bearer token");
	const sub = await verifyJwt(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Unauthenticated", "Invalid token");
	return org;
}

function ownedEvent(org: OrganizerRec, id: string): EventRec {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id)
		throw new ApiError(404, "Not found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parseBody(c, signupSchema);
	if (organizersByEmail.has(body.email))
		throw new ApiError(409, "Conflict", "Email already taken");
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const rec: OrganizerRec = {
		id: crypto.randomUUID(),
		name: body.name,
		email: body.email,
		salt,
		passwordHash: await hashPassword(body.password, salt),
	};
	// re-check after the await to avoid races
	if (organizersByEmail.has(body.email))
		throw new ApiError(409, "Conflict", "Email already taken");
	organizers.set(rec.id, rec);
	organizersByEmail.set(rec.email, rec);
	return json({ organizer: publicOrganizer(rec) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parseBody(c, loginSchema);
	const rec = organizersByEmail.get(body.email);
	const salt = rec ? rec.salt : new Uint8Array(new ArrayBuffer(16));
	const hash = await hashPassword(body.password, salt);
	if (!rec || !safeEqual(hash, rec.passwordHash))
		throw new ApiError(401, "Unauthenticated", "Invalid email or password");
	return json({ organizer: publicOrganizer(rec), token: await signJwt(rec.id) });
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parseBody(c, eventSchema);
	if (slugs.has(body.slug)) throw new ApiError(409, "Conflict", "Slug already taken");
	const ev: EventRec = {
		id: crypto.randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	return json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return json({ event: ownedEvent(org, c.req.param("id")) });
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(org, c.req.param("id"));
	const body = await parseBody(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return json({ event: ev });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const body = await parseBody(c, ticketSchema);
	const sold = ticketCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const t: TicketRec = {
		id: crypto.randomUUID(),
		eventId: ev.id,
		buyerEmail: body.buyerEmail,
	};
	tickets.set(t.id, t);
	ticketCount.set(ev.id, sold + 1);
	return json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal server error");
});

export default app;
