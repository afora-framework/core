import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string; salt: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventsBySlug = new Set<string>();
const tickets = new Map<string, Ticket>();
const ticketCounts = new Map<string, number>();

const problem = (c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) => {
	const body: { type: string; title: string; status: number; detail?: string } = {
		type: "about:blank",
		title,
		status,
	};
	if (detail) body.detail = detail;
	return c.body(JSON.stringify(body), status, { "content-type": "application/problem+json" });
};

const hex = (buf: ArrayBuffer | Uint8Array) =>
	Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

const hashPassword = async (password: string, salt: string) =>
	hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + password)));

const secret = () => process.env.JWT_SECRET ?? "";

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
const passwordSchema = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^A-Za-z0-9]/);

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email: emailSchema,
	password: passwordSchema,
});
const loginSchema = z.object({ email: emailSchema, password: z.string().max(1000) });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z
		.string()
		.max(100)
		.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

const parseBody = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | null> => {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return null;
	}
	const r = schema.safeParse(raw);
	return r.success ? r.data : null;
};

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>().basePath("/api");

const auth = async (c: Context<Env>, next: Next) => {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	if (!m) return problem(c, 401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, secret(), "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			return problem(c, 401, "Unauthorized", "Invalid token");
		}
		c.set("organizerId", sub);
	} catch {
		return problem(c, 401, "Unauthorized", "Invalid token");
	}
	await next();
};

app.post("/organizers", async (c) => {
	const data = await parseBody(c, signupSchema);
	if (!data) return problem(c, 400, "Bad Request", "Invalid body");
	if (organizersByEmail.has(data.email)) return problem(c, 409, "Conflict", "Email already taken");
	const id = crypto.randomUUID();
	const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
	const passwordHash = await hashPassword(data.password, salt);
	const o = { id, name: data.name, email: data.email, passwordHash, salt };
	organizers.set(id, o);
	organizersByEmail.set(data.email, id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/sessions", async (c) => {
	const data = await parseBody(c, loginSchema);
	if (!data) return problem(c, 400, "Bad Request", "Invalid body");
	const id = organizersByEmail.get(data.email);
	const o = id ? organizers.get(id) : undefined;
	if (!o) return problem(c, 401, "Unauthorized", "Invalid credentials");
	const h = await hashPassword(data.password, o.salt);
	if (h !== o.passwordHash) return problem(c, 401, "Unauthorized", "Invalid credentials");
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 86400 }, secret(), "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/events", auth, async (c) => {
	const data = await parseBody(c, eventSchema);
	if (!data) return problem(c, 400, "Bad Request", "Invalid body");
	if (eventsBySlug.has(data.slug)) return problem(c, 409, "Conflict", "Slug already taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: data.title,
		slug: data.slug,
		capacity: data.capacity,
	};
	events.set(event.id, event);
	eventsBySlug.add(event.slug);
	return c.json({ event }, 201);
});

const ownEvent = (c: Context<Env>) => {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
};

app.get("/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const data = await parseBody(c, patchSchema);
	if (!data) return problem(c, 400, "Bad Request", "Invalid body");
	if (data.title !== undefined) e.title = data.title;
	if (data.capacity !== undefined) e.capacity = data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const data = await parseBody(c, ticketSchema);
	if (!data) return problem(c, 400, "Bad Request", "Invalid body");
	const sold = ticketCounts.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: data.buyerEmail };
	tickets.set(ticket.id, ticket);
	ticketCounts.set(e.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((err, c) => {
	console.error(err);
	return problem(c, 500, "Internal Server Error");
});

export default app;
