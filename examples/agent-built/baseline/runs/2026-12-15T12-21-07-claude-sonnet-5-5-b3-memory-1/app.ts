import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer & { passwordHash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventsBySlug = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Bytes {
	const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(p);
	const out: Bytes = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function secret(): string {
	return process.env.JWT_SECRET ?? "";
}
async function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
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

async function hashPassword(password: string, saltB?: Bytes): Promise<string> {
	const salt: Bytes = saltB ?? crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = new Uint8Array(
		await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256),
	);
	return `${b64url(salt)}.${b64url(bits)}`;
}
async function checkPassword(password: string, stored: string): Promise<boolean> {
	const [saltS, hashS] = stored.split(".");
	if (!saltS || !hashS) return false;
	const computed = (await hashPassword(password, fromB64url(saltS))).split(".")[1] ?? "";
	if (computed.length !== hashS.length) return false;
	let diff = 0;
	for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ hashS.charCodeAt(i);
	return diff === 0;
}
const DUMMY_HASH_PROMISE = hashPassword("Dummy-password-1");

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail !== undefined) body.detail = detail;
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
const email = z.string().trim().min(1).max(320).email();

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
const createEventSchema = z.object({
	title: z.string().trim().min(1).max(300),
	slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchEventSchema = z.object({
	title: z.string().trim().min(1).max(300).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "The body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(c, 400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

function publicOrganizer(o: Organizer & { passwordHash: string }): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}
function publicEvent(e: Event) {
	return { ...e, tickets: soldCount.get(e.id) ?? 0 };
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

async function auth(c: Context<Env>, next: () => Promise<void>) {
	const header = c.req.header("Authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	const sub = m && m[1] ? await verifyJwt(m[1]) : null;
	if (!sub || !organizers.has(sub)) return problem(c, 401, "Unauthorized", "Missing or invalid token");
	c.set("organizerId", sub);
	await next();
}

app.use("/api/events/:id", auth);
app.use("/api/events", auth);

app.post("/api/organizers", async (c) => {
	const r = await parseBody(c, signupSchema);
	if (!r.ok) return r.res;
	const mail = r.data.email.toLowerCase();
	if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const o = { id, name: r.data.name, email: mail, passwordHash: await hashPassword(r.data.password) };
	if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "The email is taken");
	organizers.set(id, o);
	organizersByEmail.set(mail, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const r = await parseBody(c, loginSchema);
	if (!r.ok) return r.res;
	const id = organizersByEmail.get(r.data.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) {
		await checkPassword(r.data.password, await DUMMY_HASH_PROMISE);
		return problem(c, 401, "Unauthorized", "Invalid email or password");
	}
	if (!(await checkPassword(r.data.password, o.passwordHash))) {
		return problem(c, 401, "Unauthorized", "Invalid email or password");
	}
	return c.json({ organizer: publicOrganizer(o), token: await signJwt(o.id) }, 200);
});

app.post("/api/events", async (c) => {
	const r = await parseBody(c, createEventSchema);
	if (!r.ok) return r.res;
	if (eventsBySlug.has(r.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
	const e: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: r.data.title,
		slug: r.data.slug,
		capacity: r.data.capacity,
	};
	events.set(e.id, e);
	eventsBySlug.add(e.slug);
	return c.json({ event: publicEvent(e) }, 201);
});

function ownEvent(c: Context<Env>): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: publicEvent(e) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const r = await parseBody(c, patchEventSchema);
	if (!r.ok) return r.res;
	if (r.data.capacity !== undefined && r.data.capacity < (soldCount.get(e.id) ?? 0)) {
		return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets already sold");
	}
	if (r.data.title !== undefined) e.title = r.data.title;
	if (r.data.capacity !== undefined) e.capacity = r.data.capacity;
	return c.json({ event: publicEvent(e) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const r = await parseBody(c, ticketSchema);
	if (!r.ok) return r.res;
	const sold = soldCount.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: r.data.buyerEmail.toLowerCase() };
	tickets.set(t.id, t);
	soldCount.set(e.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((err, c) => {
	void err;
	return problem(c, 500, "Internal Server Error");
});

export default app;
