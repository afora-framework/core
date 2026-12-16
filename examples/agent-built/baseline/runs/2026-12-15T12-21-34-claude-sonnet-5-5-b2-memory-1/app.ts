import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Status = 400 | 401 | 404 | 409 | 422 | 500;

class HttpError extends Error {
	constructor(
		public status: Status,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(c: Context, status: Status, title: string, detail?: string) {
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

interface Organizer {
	id: string;
	name: string;
	email: string;
	passwordHash: string;
	salt: string;
}
interface EventRec {
	id: string;
	organizerId: string;
	title: string;
	slug: string;
	capacity: number;
}
interface Ticket {
	id: string;
	eventId: string;
	buyerEmail: string;
}

const organizers = new Map<string, Organizer>();
const organizersByEmail = new Map<string, Organizer>();
const events = new Map<string, EventRec>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
function toHex(buf: ArrayBuffer): string {
	return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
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

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: EventRec) => ({
	id: e.id,
	organizerId: e.organizerId,
	title: e.title,
	slug: e.slug,
	capacity: e.capacity,
});

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.strictObject({
	email: z.string(),
	password: z.string(),
});
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({
	buyerEmail: emailSchema,
});

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Invalid input", "Body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new HttpError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

async function authenticate(c: Context): Promise<Organizer> {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	const secret = process.env.JWT_SECRET;
	if (!m || !secret) throw new HttpError(401, "Unauthenticated", "Missing or invalid token");
	try {
		const payload = await verify(m[1]!, secret, "HS256");
		const sub = payload.sub;
		const org = typeof sub === "string" ? organizers.get(sub) : undefined;
		if (!org) throw new Error("no organizer");
		return org;
	} catch {
		throw new HttpError(401, "Unauthenticated", "Missing or invalid token");
	}
}

function ownedEvent(id: string, org: Organizer): EventRec {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not found", "Event not found");
	return ev;
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const data = await parse(c, signupSchema);
	if (organizersByEmail.has(data.email)) throw new HttpError(409, "Conflict", "Email already taken");
	const salt = crypto.randomUUID();
	const org: Organizer = {
		id: crypto.randomUUID(),
		name: data.name,
		email: data.email,
		salt,
		passwordHash: await hashPassword(data.password, salt),
	};
	if (organizersByEmail.has(data.email)) throw new HttpError(409, "Conflict", "Email already taken");
	organizers.set(org.id, org);
	organizersByEmail.set(org.email, org);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const data = await parse(c, loginSchema);
	const secret = process.env.JWT_SECRET;
	if (!secret) throw new HttpError(500, "Server misconfigured");
	const org = organizersByEmail.get(data.email.trim().toLowerCase());
	const salt = org?.salt ?? "none";
	const hash = await hashPassword(data.password, salt);
	if (!org || !safeEqual(hash, org.passwordHash)) {
		throw new HttpError(401, "Unauthenticated", "Invalid email or password");
	}
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: org.id, iat: now, exp: now + 3600 }, secret, "HS256");
	return c.json({ organizer: publicOrganizer(org), token }, 200);
});

app.post("/api/events", async (c) => {
	const org = await authenticate(c);
	const data = await parse(c, eventSchema);
	if (slugs.has(data.slug)) throw new HttpError(409, "Conflict", "Slug already taken");
	const ev: EventRec = { id: crypto.randomUUID(), organizerId: org.id, ...data };
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: publicEvent(ev) }, 201);
});

app.get("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	return c.json({ event: publicEvent(ownedEvent(c.req.param("id"), org)) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), org);
	const data = await parse(c, patchSchema);
	if (data.title !== undefined) ev.title = data.title;
	if (data.capacity !== undefined) ev.capacity = data.capacity;
	return c.json({ event: publicEvent(ev) }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new HttpError(404, "Not found", "Event not found");
	const data = await parse(c, ticketSchema);
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new HttpError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: data.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not found"));
app.onError((err, c) => {
	if (err instanceof HttpError) return problem(c, err.status, err.title, err.detail);
	return problem(c, 500, "Internal server error");
});

export default app;
