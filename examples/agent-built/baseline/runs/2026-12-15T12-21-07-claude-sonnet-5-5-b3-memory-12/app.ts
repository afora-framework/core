import { Hono, type Context, type Next } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
	const bin = atob(p);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function secret(): string {
	return process.env.JWT_SECRET ?? "";
}

async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const now = Math.floor(Date.now() / 1000);
	const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 86400 })));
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
		const expected = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(`${h}.${p}`)));
		if (b64url(expected) !== s) return null;
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Math.floor(Date.now() / 1000)) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return b64url(new Uint8Array(bits));
}

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, { "Content-Type": "application/problem+json" });
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1),
	email: z.email(),
	password,
});
const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.object({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: z.email() });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "The body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return {
			ok: false,
			res: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")),
		};
	}
	return { ok: true, data: r.data };
}

type Env = { Variables: { organizerId: string } };

const auth = async (c: Context<Env>, next: Next) => {
	const h = c.req.header("Authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(h);
	if (!m) return problem(c, 401, "Unauthorized", "Missing or malformed bearer token");
	const sub = await verifyToken(m[1]!);
	if (!sub || !organizers.has(sub)) return problem(c, 401, "Unauthorized", "Invalid token");
	c.set("organizerId", sub);
	await next();
};

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

const app = new Hono<Env>();

app.post("/api/organizers", async (c) => {
	const r = await readBody(c, signupSchema);
	if (!r.ok) return r.res;
	const email = r.data.email.toLowerCase();
	if (emailIndex.has(email)) return problem(c, 409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const hash = await hashPassword(r.data.password, salt);
	if (emailIndex.has(email)) return problem(c, 409, "Conflict", "The email is taken");
	const o = { id, name: r.data.name, email, salt, hash };
	organizers.set(id, o);
	emailIndex.set(email, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const r = await readBody(c, loginSchema);
	if (!r.ok) return r.res;
	const id = emailIndex.get(r.data.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(c, 401, "Unauthorized", "Invalid credentials");
	const hash = await hashPassword(r.data.password, o.salt);
	if (hash !== o.hash) return problem(c, 401, "Unauthorized", "Invalid credentials");
	return c.json({ organizer: publicOrganizer(o), token: await signToken(o.id) }, 200);
});

app.post("/api/events", auth, async (c) => {
	const r = await readBody(c, eventSchema);
	if (!r.ok) return r.res;
	if (slugs.has(r.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: r.data.title,
		slug: r.data.slug,
		capacity: r.data.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	soldCount.set(event.id, 0);
	return c.json({ event }, 201);
});

function ownEvent(c: Context<Env>): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const r = await readBody(c, patchSchema);
	if (!r.ok) return r.res;
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	if (r.data.capacity !== undefined && r.data.capacity < (soldCount.get(e.id) ?? 0)) {
		return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (r.data.title !== undefined) e.title = r.data.title;
	if (r.data.capacity !== undefined) e.capacity = r.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const r = await readBody(c, ticketSchema);
	if (!r.ok) return r.res;
	const e = events.get(c.req.param("eventId") ?? "");
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const sold = soldCount.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: r.data.buyerEmail };
	tickets.set(ticket.id, ticket);
	soldCount.set(e.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((err, c) => {
	console.error(err);
	return problem(c, 500, "Internal Server Error");
});

export default app;
