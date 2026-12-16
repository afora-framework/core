import { Hono } from "hono";
import type { Context, Next } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const ticketCount = new Map<string, number>();

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array<ArrayBuffer> {
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(p);
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}
function bytes(s: string): Uint8Array<ArrayBuffer> {
	const e = enc.encode(s);
	const out = new Uint8Array(new ArrayBuffer(e.length));
	out.set(e);
	return out;
}

function hmacKey(usage: "sign" | "verify") {
	return crypto.subtle.importKey("raw", bytes(process.env.JWT_SECRET ?? ""), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const iat = Math.floor(Date.now() / 1000);
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat, exp: iat + 86400 })));
	const sig = await crypto.subtle.sign("HMAC", await hmacKey("sign"), bytes(`${header}.${payload}`));
	return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function verifyToken(token: string): Promise<string | null> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		const [h, p, s] = parts as [string, string, string];
		const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
		if (header.alg !== "HS256") return null;
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), fromB64url(s), bytes(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function hashPassword(password: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
	const key = await crypto.subtle.importKey("raw", bytes(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 20000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function problem(_c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json" } });
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().trim().email();

const signupSchema = z.object({ name: z.string().trim().min(1), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({ title: z.string().trim().min(1).optional(), capacity: z.number().int().min(1).optional() });
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ data: T } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return { error: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
	}
	return { data: r.data };
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: Event) => ({ ...e });

const app = new Hono<{ Variables: { organizerId: string } }>();

async function auth(c: Context, next: Next) {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
	if (!m) return problem(c, 401, "Unauthorized", "Missing bearer token");
	const sub = await verifyToken((m[1] ?? "").trim());
	if (!sub || !organizers.has(sub)) return problem(c, 401, "Unauthorized", "Invalid token");
	c.set("organizerId", sub);
	await next();
}

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const { name, password: pw } = p.data;
	const mail = p.data.email.toLowerCase();
	if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const hash = await hashPassword(pw, salt);
	if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const id = crypto.randomUUID();
	const o = { id, name, email: mail, salt: b64url(salt), hash };
	organizers.set(id, o);
	organizersByEmail.set(mail, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const id = organizersByEmail.get(p.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(c, 401, "Unauthorized", "Invalid credentials");
	const hash = await hashPassword(p.data.password, fromB64url(o.salt));
	if (hash !== o.hash) return problem(c, 401, "Unauthorized", "Invalid credentials");
	const token = await signToken(o.id);
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const e: Event = { id: crypto.randomUUID(), organizerId: c.get("organizerId"), ...p.data };
	events.set(e.id, e);
	slugs.add(e.slug);
	return c.json({ event: publicEvent(e) }, 201);
});

function ownEvent(id: string, organizerId: string): Event | undefined {
	const e = events.get(id);
	return e && e.organizerId === organizerId ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c.req.param("id") ?? "", c.get("organizerId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: publicEvent(e) }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c.req.param("id") ?? "", c.get("organizerId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return c.json({ event: publicEvent(e) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const sold = ticketCount.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
	tickets.set(t.id, t);
	ticketCount.set(e.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
