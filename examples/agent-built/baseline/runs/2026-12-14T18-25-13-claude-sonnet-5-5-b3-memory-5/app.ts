import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = {
	id: string;
	organizerId: string;
	title: string;
	slug: string;
	capacity: number;
};
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) =>
	[...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
		"deriveBits",
	]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
		key,
		256,
	);
	return hex(bits);
}

function problem(status: number, title: string, detail?: string): Response {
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

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });

const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const emailSchema = z.string().max(320).pipe(z.email());

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(300),
	slug: z
		.string()
		.min(1)
		.max(200)
		.regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(300).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | Response> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return problem(400, "Bad Request", "The body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return problem(
			400,
			"Bad Request",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

async function auth(c: Context<Env>, next: Next) {
	const h = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(h);
	if (!m) return problem(401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, process.env.JWT_SECRET ?? "", "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			return problem(401, "Unauthorized", "Invalid token");
		}
		c.set("organizerId", sub);
	} catch {
		return problem(401, "Unauthorized", "Invalid token");
	}
	await next();
}

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	if (body instanceof Response) return body;
	const email = body.email.toLowerCase();
	if (organizersByEmail.has(email)) return problem(409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const hash = await hashPassword(body.password, salt);
	if (organizersByEmail.has(email)) return problem(409, "Conflict", "The email is taken");
	const o = { id, name: body.name, email, salt, hash };
	organizers.set(id, o);
	organizersByEmail.set(email, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	if (body instanceof Response) return body;
	const id = organizersByEmail.get(body.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const hash = await hashPassword(body.password, o?.salt ?? "none");
	if (!o || hash !== o.hash) return problem(401, "Unauthorized", "Invalid email or password");
	const now = Math.floor(Date.now() / 1000);
	const token = await sign(
		{ sub: o.id, iat: now, exp: now + 3600 },
		process.env.JWT_SECRET ?? "",
		"HS256",
	);
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const body = await parse(c, eventSchema);
	if (body instanceof Response) return body;
	if (slugs.has(body.slug)) return problem(409, "Conflict", "The slug is taken");
	const e: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return c.json({ event: e }, 201);
});

function ownEvent(c: Context<Env>): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	const body = await parse(c, patchSchema);
	if (body instanceof Response) return body;
	if (body.capacity !== undefined && body.capacity < (tickets.get(e.id)?.length ?? 0)) {
		return problem(422, "Unprocessable Entity", "Capacity is below the tickets already sold");
	}
	if (body.title !== undefined) e.title = body.title;
	if (body.capacity !== undefined) e.capacity = body.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const body = await parse(c, ticketSchema);
	if (body instanceof Response) return body;
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(404, "Not Found", "No such event");
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) return problem(422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not Found"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
