import { Hono, type Context, type Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: Bytes; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const ticketCount = new Map<string, number>();

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: Bytes): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 10000 },
		key,
		256,
	);
	return toHex(bits);
}

function problem(status: number, title: string, detail?: string): Response {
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

const email = z.string().trim().min(1).max(254).pipe(z.email());
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^a-zA-Z0-9]/, "needs a symbol");

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

class BadRequest extends Error {}

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new BadRequest("body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new BadRequest(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
	}
	return r.data;
}

const app = new Hono<{ Variables: { organizerId: string } }>();

app.onError((err) => {
	if (err instanceof BadRequest) return problem(400, "Bad Request", err.message);
	return problem(500, "Internal Server Error");
});
app.notFound(() => problem(404, "Not Found"));

async function auth(c: Context, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(.+)$/i.exec(header);
	if (!m) return problem(401, "Unauthorized", "missing bearer token");
	try {
		const payload = await verify(m[1]!, process.env.JWT_SECRET ?? "", "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) return problem(401, "Unauthorized", "invalid token");
		c.set("organizerId", sub);
	} catch {
		return problem(401, "Unauthorized", "invalid token");
	}
	await next();
}

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const mail = body.email.toLowerCase();
	if (organizerByEmail.has(mail)) return problem(409, "Conflict", "email is taken");
	const organizer: Organizer = { id: crypto.randomUUID(), name: body.name, email: mail };
	const salt = crypto.getRandomValues(new Uint8Array(16));
	credentials.set(organizer.id, { salt, hash: await hashPassword(body.password, salt) });
	organizers.set(organizer.id, organizer);
	organizerByEmail.set(mail, organizer.id);
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const cred = id ? credentials.get(id) : undefined;
	if (!id || !cred) return problem(401, "Unauthorized", "invalid credentials");
	if ((await hashPassword(body.password, cred.salt)) !== cred.hash) {
		return problem(401, "Unauthorized", "invalid credentials");
	}
	const token = await sign(
		{ sub: id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 },
		process.env.JWT_SECRET ?? "",
		"HS256",
	);
	return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) return problem(409, "Conflict", "slug is taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId"),
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	return c.json({ event }, 201);
});

function ownEvent(c: Context, id: string): Event | undefined {
	const ev = events.get(id);
	return ev && ev.organizerId === c.get("organizerId") ? ev : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const ev = ownEvent(c, c.req.param("id") ?? "");
	if (!ev) return problem(404, "Not Found", "no such event");
	return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const body = await parse(c, patchSchema);
	const ev = ownEvent(c, c.req.param("id") ?? "");
	if (!ev) return problem(404, "Not Found", "no such event");
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) return problem(404, "Not Found", "no such event");
	const body = await parse(c, ticketSchema);
	const sold = ticketCount.get(ev.id) ?? 0;
	if (sold >= ev.capacity) return problem(422, "Unprocessable Entity", "the event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail.toLowerCase() };
	tickets.set(ticket.id, ticket);
	ticketCount.set(ev.id, sold + 1);
	return c.json({ ticket }, 201);
});

export default app;
