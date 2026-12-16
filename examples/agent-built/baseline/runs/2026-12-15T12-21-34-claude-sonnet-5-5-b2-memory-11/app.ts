import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Buffer; hash: Buffer }>(); // by organizer id
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventBySlug = new Map<string, string>();
const tickets = new Map<string, Ticket[]>(); // by event id

class ApiError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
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

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.strictObject({
	email: emailSchema,
	password: z.string().max(128),
});
const slugSchema = z
	.string()
	.min(1)
	.max(100)
	.regex(/^[a-z0-9-]+$/);
const eventSchema = z.strictObject({
	title: z.string().trim().min(1).max(200),
	slug: slugSchema,
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: emailSchema });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ApiError(400, "Invalid input", "body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new ApiError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

function hashPassword(password: string, salt: Buffer) {
	return scryptSync(password, salt, 64);
}

const dummySalt = randomBytes(16);
const dummyHash = hashPassword("dummy-Password-1!", dummySalt);

function secret() {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

async function authenticate(c: Context): Promise<string> {
	const header = c.req.header("authorization");
	if (!header) throw new ApiError(401, "Unauthenticated", "missing bearer token");
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	if (!m) throw new ApiError(401, "Unauthenticated", "malformed authorization header");
	try {
		const payload = await verify(m[1]!, secret(), "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			throw new Error("unknown subject");
		}
		return sub;
	} catch {
		throw new ApiError(401, "Unauthenticated", "invalid or expired token");
	}
}

function ownedEvent(id: string, organizerId: string): Event {
	const ev = events.get(id);
	if (!ev || ev.organizerId !== organizerId) throw new ApiError(404, "Event not found");
	return ev;
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (organizerByEmail.has(body.email)) throw new ApiError(409, "Email already taken");
	const organizer: Organizer = { id: randomUUID(), name: body.name, email: body.email };
	const salt = randomBytes(16);
	organizers.set(organizer.id, organizer);
	organizerByEmail.set(organizer.email, organizer.id);
	credentials.set(organizer.id, { salt, hash: hashPassword(body.password, salt) });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email);
	const cred = id ? credentials.get(id) : undefined;
	const candidate = hashPassword(body.password, cred ? cred.salt : dummySalt);
	const ok = timingSafeEqual(candidate, cred ? cred.hash : dummyHash) && !!cred;
	if (!ok || !id) throw new ApiError(401, "Invalid credentials");
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: id, iat: now, exp: now + 3600 }, secret(), "HS256");
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", async (c) => {
	const organizerId = await authenticate(c);
	const body = await parse(c, eventSchema);
	if (eventBySlug.has(body.slug)) throw new ApiError(409, "Slug already taken");
	const event: Event = {
		id: randomUUID(),
		organizerId,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	eventBySlug.set(event.slug, event.id);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
	const organizerId = await authenticate(c);
	return c.json({ event: ownedEvent(c.req.param("id"), organizerId) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const organizerId = await authenticate(c);
	const ev = ownedEvent(c.req.param("id"), organizerId);
	const body = await parse(c, patchSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	const ev = events.get(c.req.param("eventId"));
	if (!ev) throw new ApiError(404, "Event not found");
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new ApiError(422, "Event is sold out");
	const ticket: Ticket = { id: randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not found"));

app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.detail);
	const status = (err as { status?: number }).status;
	if (typeof status === "number" && status >= 400 && status < 500) {
		return problem(status, err.message || "Request error");
	}
	return problem(500, "Internal server error");
});

export default app;
