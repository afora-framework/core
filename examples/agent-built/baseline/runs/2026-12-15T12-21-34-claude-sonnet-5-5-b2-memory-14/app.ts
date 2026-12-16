import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer>();
const organizersByEmail = new Map<string, string>();
const credentials = new Map<string, { salt: Bytes; hash: string }>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];

const enc = { encode: (s: string): Bytes => Uint8Array.from(new TextEncoder().encode(s)) };

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Bytes {
	const p = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	const secret = process.env.JWT_SECRET ?? "";
	return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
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
		if (!process.env.JWT_SECRET) return null;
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
	const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 60000 }, key, 256);
	return b64url(new Uint8Array(bits));
}

function problem(_c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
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

async function readBody<S extends z.ZodType>(
	c: Context,
	schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Invalid input", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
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
	.regex(/[a-z]/, "must contain a lowercase letter")
	.regex(/[A-Z]/, "must contain an uppercase letter")
	.regex(/[0-9]/, "must contain a digit")
	.regex(/[^A-Za-z0-9]/, "must contain a symbol");

const email = z.string().trim().max(254).pipe(z.email());

const signupSchema = z.strictObject({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only").max(100),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: email });

const app = new Hono();

async function authenticate(c: Context): Promise<string | null> {
	const h = c.req.header("authorization");
	if (!h) return null;
	const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
	if (!m) return null;
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) return null;
	return sub;
}

app.post("/api/organizers", async (c) => {
	const b = await readBody(c, signupSchema);
	if (!b.ok) return b.res;
	const mail = b.data.email.toLowerCase();
	if (organizersByEmail.has(mail)) return problem(c, 409, "Email already taken");
	const id = crypto.randomUUID();
	const org: Organizer = { id, name: b.data.name, email: mail };
	// reserve before awaiting so concurrent signups cannot share an email
	organizersByEmail.set(mail, id);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	credentials.set(id, { salt, hash: await hashPassword(b.data.password, salt) });
	organizers.set(id, org);
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const b = await readBody(c, loginSchema);
	if (!b.ok) return b.res;
	const id = organizersByEmail.get(b.data.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	if (!id || !cred) {
		await hashPassword(b.data.password, new Uint8Array(16));
		return problem(c, 401, "Invalid credentials");
	}
	const h = await hashPassword(b.data.password, cred.salt);
	const org = organizers.get(id);
	if (h !== cred.hash || !org) return problem(c, 401, "Invalid credentials");
	return c.json({ organizer: org, token: await signToken(id) }, 200);
});

app.post("/api/events", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthenticated");
	const b = await readBody(c, eventSchema);
	if (!b.ok) return b.res;
	if (slugs.has(b.data.slug)) return problem(c, 409, "Slug already taken");
	const ev: Event = {
		id: crypto.randomUUID(),
		organizerId: uid,
		title: b.data.title,
		slug: b.data.slug,
		capacity: b.data.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthenticated");
	const ev = events.get(c.req.param("id"));
	if (!ev || ev.organizerId !== uid) return problem(c, 404, "Event not found");
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthenticated");
	const ev = events.get(c.req.param("id"));
	if (!ev || ev.organizerId !== uid) return problem(c, 404, "Event not found");
	const b = await readBody(c, patchSchema);
	if (!b.ok) return b.res;
	if (b.data.title !== undefined) ev.title = b.data.title;
	if (b.data.capacity !== undefined) ev.capacity = b.data.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const b = await readBody(c, ticketSchema);
	if (!b.ok) return b.res;
	const ev = events.get(c.req.param("eventId"));
	if (!ev) return problem(c, 404, "Event not found");
	const sold = tickets.filter((t) => t.eventId === ev.id).length;
	if (sold >= ev.capacity) return problem(c, 422, "Event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: b.data.buyerEmail.toLowerCase() };
	tickets.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not found"));
app.onError((_err, c) => problem(c, 500, "Internal error"));

export default app;
