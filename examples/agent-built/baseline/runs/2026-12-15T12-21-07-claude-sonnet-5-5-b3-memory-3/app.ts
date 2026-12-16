import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Stored = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Stored>();
const emails = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array<ArrayBuffer> {
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
	const bin = atob(p);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	const secret = process.env.JWT_SECRET ?? "";
	return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signJwt(sub: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const now = Math.floor(Date.now() / 1000);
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
		const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), fromB64url(s), enc.encode(`${h}.${p}`));
		if (!ok) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return d === 0;
}

const dummySalt = crypto.getRandomValues(new Uint8Array(16));

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, { "content-type": "application/problem+json" });
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");
const email = z.string().trim().max(254).pipe(z.email());

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(c, 400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

const publicOrganizer = (o: Stored): Organizer => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: Event) => ({ ...e, sold: tickets.get(e.id)?.length ?? 0 });

const app = new Hono<{ Variables: { organizerId: string } }>();

app.post("/api/organizers", async (c) => {
	const b = await readBody(c, signupSchema);
	if (!b.ok) return b.res;
	const mail = b.data.email.toLowerCase();
	if (emails.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const o: Stored = {
		id: crypto.randomUUID(),
		name: b.data.name,
		email: mail,
		salt: b64url(salt),
		hash: await derive(b.data.password, salt),
	};
	if (emails.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	organizers.set(o.id, o);
	emails.set(mail, o.id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const b = await readBody(c, loginSchema);
	if (!b.ok) return b.res;
	const id = emails.get(b.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const salt = o ? fromB64url(o.salt) : dummySalt;
	const hash = await derive(b.data.password, salt);
	if (!o || !safeEqual(hash, o.hash)) return problem(c, 401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: publicOrganizer(o), token: await signJwt(o.id) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const b = await readBody(c, ticketSchema);
	if (!b.ok) return b.res;
	const ev = events.get(c.req.param("eventId"));
	if (!ev) return problem(c, 404, "Not Found", "No such event");
	const list = tickets.get(ev.id) ?? [];
	if (list.length >= ev.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: b.data.buyerEmail.toLowerCase() };
	list.push(t);
	tickets.set(ev.id, list);
	return c.json({ ticket: t }, 201);
});

app.use("/api/events", async (c, next) => auth(c, next));
app.use("/api/events/:id", async (c, next) => auth(c, next));

async function auth(c: Context<{ Variables: { organizerId: string } }>, next: () => Promise<void>) {
	const h = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(h);
	const sub = m ? await verifyJwt(m[1]!) : null;
	if (!sub || !organizers.has(sub)) return problem(c, 401, "Unauthorized", "Missing or invalid token");
	c.set("organizerId", sub);
	await next();
}

app.post("/api/events", async (c) => {
	const b = await readBody(c, eventSchema);
	if (!b.ok) return b.res;
	if (slugs.has(b.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const e: Event = { id: crypto.randomUUID(), organizerId: c.get("organizerId"), ...b.data };
	events.set(e.id, e);
	slugs.add(e.slug);
	return c.json({ event: publicEvent(e) }, 201);
});

app.get("/api/events/:id", (c) => {
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== c.get("organizerId")) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: publicEvent(e) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== c.get("organizerId")) return problem(c, 404, "Not Found", "No such event");
	const b = await readBody(c, patchSchema);
	if (!b.ok) return b.res;
	if (b.data.title !== undefined) e.title = b.data.title;
	if (b.data.capacity !== undefined) e.capacity = b.data.capacity;
	return c.json({ event: publicEvent(e) }, 200);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
