import { Hono, type Context } from "hono";
import { z } from "zod";

type Bytes = Uint8Array<ArrayBuffer>;
type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const organizerByEmail = new Map<string, string>();
const credentials = new Map<string, { salt: Bytes; hash: Bytes }>();
const events = new Map<string, Event>();
const eventSlugs = new Set<string>();
const tickets: Ticket[] = [];
const soldCount = new Map<string, number>();

class ApiError extends Error {
	constructor(
		public status: 400 | 401 | 404 | 409 | 422,
		public title: string,
		detail?: string,
	) {
		super(detail ?? title);
	}
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Bytes {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
	const pad = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(pad + "=".repeat((4 - (pad.length % 4)) % 4));
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function utf8(s: string): Bytes {
	const e = enc.encode(s);
	const out = new Uint8Array(new ArrayBuffer(e.length));
	out.set(e);
	return out;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function hmacKey(): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", utf8(secret()), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	]);
}

async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(utf8(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(utf8(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), utf8(data)));
	return `${data}.${b64url(sig)}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey(), unb64url(s), utf8(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(unb64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(pw: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", utf8(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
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

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const email = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.strictObject({ name: z.string().trim().min(1), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only"),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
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

async function auth(c: Context): Promise<string> {
	const h = c.req.header("Authorization");
	const m = h ? /^Bearer +(\S+)$/i.exec(h) : null;
	if (!m) throw new ApiError(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) throw new ApiError(401, "Unauthenticated", "Invalid or expired token");
	return sub;
}

function ownedEvent(id: string, organizerId: string): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== organizerId) throw new ApiError(404, "Not found", "No such event");
	return ev;
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizerByEmail.has(body.email)) throw new ApiError(409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await derive(body.password, salt);
	if (organizerByEmail.has(body.email)) throw new ApiError(409, "Conflict", "The email is taken");
	const organizer: Organizer = { id, name: body.name, email: body.email };
	organizers.set(id, organizer);
	organizerByEmail.set(body.email, id);
	credentials.set(id, { salt, hash });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const salt = cred?.salt ?? new Uint8Array(new ArrayBuffer(16));
	const hash = await derive(body.password, salt);
	if (!id || !cred || !equalBytes(hash, cred.hash)) {
		throw new ApiError(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const token = await signToken(id);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const organizerId = await auth(c);
	const body = await parse(c, eventSchema);
	if (eventSlugs.has(body.slug)) throw new ApiError(409, "Conflict", "The slug is taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	eventSlugs.add(event.slug);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
	const organizerId = await auth(c);
	return c.json({ event: ownedEvent(c.req.param("id"), organizerId) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const organizerId = await auth(c);
	const ev = ownedEvent(c.req.param("id"), organizerId);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const sold = soldCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	tickets.push(ticket);
	soldCount.set(ev.id, sold + 1);
	return c.json({ ticket }, 201);
});

function problem(status: number, title: string, detail?: string): Response {
	return new Response(
		JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }),
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

app.notFound(() => problem(404, "Not found", "No such route"));

app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.message);
	return problem(500, "Internal error");
});

export default app;
