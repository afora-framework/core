import { Hono } from "hono";
import type { Context, Next } from "hono";
import { HTTPException } from "hono/http-exception";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Stored = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Stored>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Map<string, string>();
const tickets = new Map<string, Ticket[]>();

class ProblemError extends Error {
	constructor(public status: number, public title: string, public detail?: string) {
		super(title);
	}
}

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const enc = new TextEncoder();
function toHex(buf: ArrayBuffer): string {
	return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 },
		key,
		256,
	);
	return toHex(bits);
}
function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const emailField = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: emailField,
	password,
});
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: emailField });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ProblemError(400, "Invalid input", "The body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new ProblemError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

async function auth(c: Context<Env>, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	if (!m) throw new ProblemError(401, "Unauthenticated", "A bearer token is required");
	let sub: unknown;
	try {
		const payload = await verify(m[1]!, secret(), "HS256");
		sub = payload.sub;
	} catch {
		throw new ProblemError(401, "Unauthenticated", "The token is invalid or expired");
	}
	if (typeof sub !== "string" || !organizers.has(sub)) {
		throw new ProblemError(401, "Unauthenticated", "The token is invalid");
	}
	c.set("organizerId", sub);
	await next();
}

function publicOrganizer(o: Stored): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizerByEmail.has(body.email)) throw new ProblemError(409, "Conflict", "The email is taken");
	const salt = crypto.randomUUID();
	const hash = await hashPassword(body.password, salt);
	if (organizerByEmail.has(body.email)) throw new ProblemError(409, "Conflict", "The email is taken");
	const o: Stored = { id: crypto.randomUUID(), name: body.name, email: body.email, salt, hash };
	organizers.set(o.id, o);
	organizerByEmail.set(o.email, o.id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const hash = await hashPassword(body.password, o ? o.salt : "unknown-salt");
	if (!o || !safeEqual(hash, o.hash)) {
		throw new ProblemError(401, "Unauthorized", "Wrong email or password");
	}
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 3600 }, secret(), "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const body = await parse(c, eventSchema);
	if (eventBySlug.has(body.slug)) throw new ProblemError(409, "Conflict", "The slug is taken");
	const e: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(e.id, e);
	eventBySlug.set(e.slug, e.id);
	tickets.set(e.id, []);
	return c.json({ event: e }, 201);
});

function ownedEvent(c: Context<Env>): Event {
	const e = events.get(c.req.param("id") ?? "");
	if (!e || e.organizerId !== c.get("organizerId")) throw new ProblemError(404, "Not found", "No such event");
	return e;
}

app.get("/api/events/:id", auth, (c) => c.json({ event: ownedEvent(c) }, 200));

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownedEvent(c);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) e.title = body.title;
	if (body.capacity !== undefined) e.capacity = body.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId") ?? "");
	if (!e) throw new ProblemError(404, "Not found", "No such event");
	const body = await parse(c, ticketSchema);
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) throw new ProblemError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found"));
app.onError((err) => {
	if (err instanceof ProblemError) return problem(err.status, err.title, err.detail);
	if (err instanceof HTTPException) return problem(err.status, err.message || "Error");
	return problem(500, "Internal server error");
});

export default app;
