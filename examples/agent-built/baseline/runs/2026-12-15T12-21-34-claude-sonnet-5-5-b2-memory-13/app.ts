import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer>();
const organizersByEmail = new Map<string, string>();
const credentials = new Map<string, { salt: Bytes; hash: Bytes }>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];

const enc = new TextEncoder();
function utf8(s: string): Bytes {
	const e = enc.encode(s);
	const out = new Uint8Array(new ArrayBuffer(e.length));
	out.set(e);
	return out;
}

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---------- crypto ----------
function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Bytes | null {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
	try {
		const p = s.replace(/-/g, "+").replace(/_/g, "/");
		const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
		const out = new Uint8Array(new ArrayBuffer(bin.length));
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	} catch {
		return null;
	}
}
async function hmacKey(): Promise<CryptoKey> {
	const secret = process.env.JWT_SECRET;
	if (!secret) throw new Error("JWT_SECRET is not set");
	return crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	]);
}
async function signToken(sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${head}.${payload}`;
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), utf8(data)));
	return `${data}.${b64url(sig)}`;
}
async function verifyToken(token: string): Promise<string | null> {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	const hb = fromB64url(h);
	const pb = fromB64url(p);
	const sb = fromB64url(s);
	if (!hb || !pb || !sb) return null;
	try {
		const header = JSON.parse(new TextDecoder().decode(hb));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey(), sb, utf8(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(pb));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}
async function derive(pw: string, salt: Bytes): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", utf8(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return new Uint8Array(bits);
}
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}
const dummySalt: Bytes = new Uint8Array(new ArrayBuffer(16));

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);
const email = z.string().trim().max(320).pipe(z.email());
const signupSchema = z.strictObject({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.infer<T> } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(400, "Invalid input", "The body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { error: problem(400, "Invalid input", detail) };
	}
	return { data: r.data };
}

// ---------- app ----------
const app = new Hono();

async function authenticate(c: Context): Promise<string | Response> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer +([^ ]+)$/i.exec(h) : null;
	if (!m) return problem(401, "Unauthenticated", "A bearer token is required");
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) return problem(401, "Unauthenticated", "The token is not valid");
	return sub;
}

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const { name, email, password } = p.data;
	const key = email.toLowerCase();
	if (organizersByEmail.has(key)) return problem(409, "Conflict", "The email is already taken");
	const id = crypto.randomUUID();
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await derive(password, salt);
	if (organizersByEmail.has(key)) return problem(409, "Conflict", "The email is already taken");
	const organizer: Organizer = { id, name, email };
	organizers.set(id, organizer);
	organizersByEmail.set(key, id);
	credentials.set(id, { salt, hash });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const id = organizersByEmail.get(p.data.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const hash = await derive(p.data.password, cred ? cred.salt : dummySalt);
	if (!id || !cred || !equalBytes(hash, cred.hash)) {
		return problem(401, "Unauthenticated", "Unknown email or wrong password");
	}
	const token = await signToken(id);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(409, "Conflict", "The slug is already taken");
	const event: Event = { id: crypto.randomUUID(), organizerId: a, ...p.data };
	events.set(event.id, event);
	slugs.add(event.slug);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const event = events.get(c.req.param("id"));
	if (!event || event.organizerId !== a) return problem(404, "Not found", "No such event");
	return c.json({ event }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const event = events.get(c.req.param("id"));
	if (!event || event.organizerId !== a) return problem(404, "Not found", "No such event");
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	if (p.data.title !== undefined) event.title = p.data.title;
	if (p.data.capacity !== undefined) event.capacity = p.data.capacity;
	return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const event = events.get(c.req.param("eventId"));
	if (!event) return problem(404, "Not found", "No such event");
	const sold = tickets.filter((t) => t.eventId === event.id).length;
	if (sold >= event.capacity) return problem(422, "Sold out", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: p.data.buyerEmail };
	tickets.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not found", "No such route"));
app.onError(() => problem(500, "Internal error"));

export default app;
