import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventsBySlug = new Set<string>();
const tickets = new Map<string, Ticket>();
const ticketCount = new Map<string, number>();

class HttpError extends Error {
	constructor(public status: number, public title: string, public detail?: string) {
		super(title);
	}
}

function problem(status: number, title: string, detail?: string) {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return toHex(bits);
}

function safeEqual(a: string, b: string) {
	if (a.length !== b.length) return false;
	let r = 0;
	for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return r === 0;
}

const email = z
	.string()
	.trim()
	.max(254)
	.regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)
	.transform((s) => s.toLowerCase());

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Bad Request", "The body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new HttpError(
			400,
			"Bad Request",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

async function auth(c: Context, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	if (!m) throw new HttpError(401, "Unauthorized", "Missing or malformed bearer token");
	const secret = process.env.JWT_SECRET ?? "";
	try {
		const payload = await verify(m[1]!, secret, "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) throw new Error("unknown subject");
		c.set("organizerId" as never, sub as never);
	} catch {
		throw new HttpError(401, "Unauthorized", "Invalid token");
	}
	await next();
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "Email already taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const hash = await hashPassword(body.password, salt);
	if (organizersByEmail.has(body.email)) throw new HttpError(409, "Conflict", "Email already taken");
	const o = { id, name: body.name, email: body.email, salt, hash };
	organizers.set(id, o);
	organizersByEmail.set(body.email, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizersByEmail.get(body.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const hash = await hashPassword(body.password, o?.salt ?? "none");
	if (!o || !safeEqual(hash, o.hash)) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	const token = await sign(
		{ sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 * 24 },
		process.env.JWT_SECRET ?? "",
		"HS256",
	);
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

function ownEvent(c: Context): Event {
	const e = events.get(c.req.param("id") ?? "");
	if (!e || e.organizerId !== (c.get("organizerId" as never) as string)) {
		throw new HttpError(404, "Not Found", "No such event");
	}
	return e;
}

app.post("/api/events", auth, async (c) => {
	const body = await parse(c, eventSchema);
	if (eventsBySlug.has(body.slug)) throw new HttpError(409, "Conflict", "Slug already taken");
	const e: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId" as never) as string,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(e.id, e);
	eventsBySlug.add(e.slug);
	return c.json({ event: e }, 201);
});

app.get("/api/events/:id", auth, (c) => c.json({ event: ownEvent(c) }, 200));

app.patch("/api/events/:id", auth, async (c) => {
	const body = await parse(c, patchSchema);
	const e = ownEvent(c);
	if (body.capacity !== undefined && body.capacity < (ticketCount.get(e.id) ?? 0)) {
		throw new HttpError(422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (body.title !== undefined) e.title = body.title;
	if (body.capacity !== undefined) e.capacity = body.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const e = events.get(c.req.param("eventId"));
	if (!e) throw new HttpError(404, "Not Found", "No such event");
	const sold = ticketCount.get(e.id) ?? 0;
	if (sold >= e.capacity) throw new HttpError(422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
	tickets.set(t.id, t);
	ticketCount.set(e.id, sold + 1);
	return c.json({ ticket: t }, 201);
});

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});
app.notFound(() => problem(404, "Not Found", "No such route"));

export default app;
