import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;

// ---------- problems ----------
class ApiError extends Error {
	constructor(
		public status: 400 | 401 | 404 | 409 | 422 | 500,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(_c: Context, status: number, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---------- crypto ----------
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(pad);
	const out: Bytes = new Uint8Array(new ArrayBuffer(bin.length));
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
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), fromB64url(s), enc.encode(`${h}.${p}`));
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

async function hashPassword(password: string, salt: Bytes): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

// ---------- store ----------
type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Bytes; hash: string }>(); // by organizer id, kept apart
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Set<string>();
const tickets = new Map<string, Ticket[]>(); // by event id

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const email = z.string().max(254).email();

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ApiError(400, "Invalid input", "The body is not valid JSON");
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

// ---------- auth ----------
async function authenticate(c: Context): Promise<Organizer> {
	const header = c.req.header("authorization");
	const m = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
	if (!m) throw new ApiError(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Unauthenticated", "The token is not valid");
	return org;
}

function ownedEvent(org: Organizer, id: string): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new ApiError(404, "Not found", "No such event");
	return ev;
}

const publicEvent = (e: Event) => ({
	id: e.id,
	organizerId: e.organizerId,
	title: e.title,
	slug: e.slug,
	capacity: e.capacity,
});

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const key = body.email.toLowerCase();
	if (organizerByEmail.has(key)) throw new ApiError(409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const salt: Bytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await hashPassword(body.password, salt);
	if (organizerByEmail.has(key)) throw new ApiError(409, "Conflict", "The email is taken");
	const org: Organizer = { id, name: body.name, email: body.email };
	organizers.set(id, org);
	organizerByEmail.set(key, id);
	credentials.set(id, { salt, hash });
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const computed = await hashPassword(body.password, cred?.salt ?? new Uint8Array(new ArrayBuffer(16)));
	if (!id || !cred || computed !== cred.hash) {
		throw new ApiError(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const org = organizers.get(id)!;
	return c.json({ organizer: org, token: await signToken(id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (eventBySlug.has(body.slug)) throw new ApiError(409, "Conflict", "The slug is taken");
	const ev: Event = { id: crypto.randomUUID(), organizerId: org.id, ...body };
	events.set(ev.id, ev);
	eventBySlug.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: publicEvent(ev) }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return c.json({ event: publicEvent(ownedEvent(org, c.req.param("id"))) });
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(org, c.req.param("id"));
	const body = await parse(c, patchSchema);
	if (body.capacity !== undefined && body.capacity < (tickets.get(ev.id)?.length ?? 0)) {
		throw new ApiError(422, "Unprocessable", "Capacity is below the number of tickets already sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: publicEvent(ev) });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const body = await parse(c, ticketSchema);
	const sold = tickets.get(ev.id)!;
	if (sold.length >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	sold.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not found", "No such route"));

app.onError((err, c) => {
	if (err instanceof ApiError) return problem(c, err.status, err.title, err.detail);
	const status = (err as { status?: number }).status;
	if (typeof status === "number" && status >= 400 && status < 500) {
		return problem(c, status, "Bad request", err.message);
	}
	return problem(c, 500, "Internal server error");
});

export default app;
