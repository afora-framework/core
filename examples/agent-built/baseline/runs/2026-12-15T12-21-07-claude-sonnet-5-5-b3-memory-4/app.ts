import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type EventT = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, EventT>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) =>
	Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return hex(bits);
}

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

const emailSchema = z.string().max(320).pipe(z.email());
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(300),
	slug: z.string().max(200).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(300).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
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

async function auth(c: Context): Promise<string> {
	const h = c.req.header("authorization");
	const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
	if (!m) throw new HttpError(401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, process.env.JWT_SECRET ?? "", "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) throw new Error("bad subject");
		return sub;
	} catch {
		throw new HttpError(401, "Unauthorized", "Invalid token");
	}
}

function publicOrganizer(o: Organizer): Organizer {
	return { id: o.id, name: o.name, email: o.email };
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const email = body.email.toLowerCase();
	if (organizersByEmail.has(email)) throw new HttpError(409, "Conflict", "The email is taken");
	const salt = crypto.randomUUID();
	const o = {
		id: crypto.randomUUID(),
		name: body.name,
		email,
		salt,
		hash: await hashPassword(body.password, salt),
	};
	if (organizersByEmail.has(email)) throw new HttpError(409, "Conflict", "The email is taken");
	organizers.set(o.id, o);
	organizersByEmail.set(email, o.id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizersByEmail.get(body.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	const hash = await hashPassword(body.password, o.salt);
	if (hash !== o.hash) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	const token = await sign(
		{ sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 },
		process.env.JWT_SECRET ?? "",
		"HS256",
	);
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", async (c) => {
	const orgId = await auth(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "The slug is taken");
	const e: EventT = {
		id: crypto.randomUUID(),
		organizerId: orgId,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return c.json({ event: e }, 201);
});

function ownEvent(id: string, orgId: string): EventT {
	const e = events.get(id);
	if (!e || e.organizerId !== orgId) throw new HttpError(404, "Not Found", "No such event");
	return e;
}

app.get("/api/events/:id", async (c) => {
	const orgId = await auth(c);
	return c.json({ event: ownEvent(c.req.param("id"), orgId) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const orgId = await auth(c);
	const body = await parse(c, patchSchema);
	const e = ownEvent(c.req.param("id"), orgId);
	if (body.capacity !== undefined && body.capacity < (tickets.get(e.id)?.length ?? 0)) {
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
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) throw new HttpError(422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});

app.notFound(() => problem(404, "Not Found", "No such route"));

export default app;
