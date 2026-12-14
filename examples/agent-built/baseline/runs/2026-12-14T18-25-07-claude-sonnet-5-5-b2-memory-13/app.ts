import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Uint8Array; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

function b64url(data: ArrayBuffer | Uint8Array): string {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
	const p = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(): Promise<CryptoKey> {
	const secret = process.env.JWT_SECRET ?? "";
	return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	]);
}

async function signJwt(sub: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const now = Math.floor(Date.now() / 1000);
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
	const data = `${header}.${payload}`;
	const sig = await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(data));
	return `${data}.${b64url(sig)}`;
}

async function verifyJwt(token: string): Promise<string | null> {
	if (!process.env.JWT_SECRET) return null;
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (!header || header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify(
			"HMAC",
			await hmacKey(),
			fromB64url(s) as never,
			enc.encode(`${h}.${p}`),
		);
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

async function hashPassword(password: string, salt: Uint8Array): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: salt as never, iterations: 50000 },
		key,
		256,
	);
	return b64url(bits);
}

function problem(c: Context, status: number, title: string, detail?: string) {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

async function readBody(c: Context): Promise<{ ok: true; data: unknown } | { ok: false; res: Response }> {
	try {
		const text = await c.req.text();
		return { ok: true, data: JSON.parse(text) };
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "The body is not valid JSON") };
	}
}

async function parse<T extends z.ZodType>(
	c: Context,
	schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: Response }> {
	const b = await readBody(c);
	if (!b.ok) return b;
	const r = schema.safeParse(b.data);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(c, 400, "Invalid input", detail) };
	}
	return { ok: true, data: r.data };
}

const password = z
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
	password,
});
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
const ticketSchema = z.strictObject({ buyerEmail: z.string().trim().email() });

const app = new Hono();

app.onError((err, c) => {
	console.error(err);
	return problem(c, 500, "Internal Server Error");
});
app.notFound((c) => problem(c, 404, "Not Found"));

async function authenticate(c: Context): Promise<string | Response> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
	if (!m) return problem(c, 401, "Unauthorized", "A bearer token is required");
	const sub = await verifyJwt(m[1]!);
	if (!sub || !organizers.has(sub)) return problem(c, 401, "Unauthorized", "Invalid or expired token");
	return sub;
}

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if (!p.ok) return p.res;
	const { name, email, password: pw } = p.data;
	const key = email.toLowerCase();
	if (organizerByEmail.has(key)) return problem(c, 409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const organizer: Organizer = { id, name, email };
	organizerByEmail.set(key, id);
	organizers.set(id, organizer);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	credentials.set(id, { salt, hash: await hashPassword(pw, salt) });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if (!p.ok) return p.res;
	const id = organizerByEmail.get(p.data.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	const salt = cred?.salt ?? new Uint8Array(16);
	const hash = await hashPassword(p.data.password, salt);
	if (!id || !cred || hash !== cred.hash) return problem(c, 401, "Unauthorized", "Wrong email or password");
	const token = await signJwt(id);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const p = await parse(c, eventSchema);
	if (!p.ok) return p.res;
	if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
	const event: Event = { id: crypto.randomUUID(), organizerId: a, ...p.data };
	slugs.add(event.slug);
	events.set(event.id, event);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

function ownedEvent(c: Context, orgId: string): Event | Response {
	const e = events.get(c.req.param("id") ?? "");
	if (!e || e.organizerId !== orgId) return problem(c, 404, "Not Found", "No such event");
	return e;
}

app.get("/api/events/:id", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const e = ownedEvent(c, a);
	if (e instanceof Response) return e;
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const a = await authenticate(c);
	if (a instanceof Response) return a;
	const e = ownedEvent(c, a);
	if (e instanceof Response) return e;
	const p = await parse(c, patchSchema);
	if (!p.ok) return p.res;
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:id/tickets", async (c) => {
	const e = events.get(c.req.param("id"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, ticketSchema);
	if (!p.ok) return p.res;
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

export default app;
