import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { organizerId: string; salt: string; hash: string }>(); // by email
const events = new Map<string, Event>();
const tickets = new Map<string, Ticket>();
const ticketCount = new Map<string, number>();

const secret = () => process.env.JWT_SECRET ?? "";

const enc = new TextEncoder();
function toHex(buf: ArrayBuffer): string {
	return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 10000 },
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
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const capacity = z.number().int().min(1);

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().regex(/^[a-z0-9-]+$/).max(100),
	capacity,
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: capacity.optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ data: T } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(400, "Bad Request", "The body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { error: problem(400, "Bad Request", detail) };
	}
	return { data: r.data };
}

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

async function auth(c: Context<Env>, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	if (!m) return problem(401, "Unauthorized", "Missing or malformed bearer token");
	try {
		const payload = await verify(m[1]!, secret(), "HS256");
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
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const { name, email: mail, password: pw } = p.data;
	if (credentials.has(mail)) return problem(409, "Conflict", "The email is taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	const organizer: Organizer = { id, name, email: mail };
	organizers.set(id, organizer);
	credentials.set(mail, { organizerId: id, salt, hash: await hashPassword(pw, salt) });
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const cred = credentials.get(p.data.email);
	if (!cred) return problem(401, "Unauthorized", "Invalid email or password");
	const h = await hashPassword(p.data.password, cred.salt);
	if (h !== cred.hash) return problem(401, "Unauthorized", "Invalid email or password");
	const organizer = organizers.get(cred.organizerId)!;
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: organizer.id, iat: now, exp: now + 3600 * 24 }, secret(), "HS256");
	return c.json({ organizer, token }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	for (const e of events.values()) {
		if (e.slug === p.data.slug) return problem(409, "Conflict", "The slug is taken");
	}
	const event: Event = { id: crypto.randomUUID(), organizerId: c.get("organizerId"), ...p.data };
	events.set(event.id, event);
	ticketCount.set(event.id, 0);
	return c.json({ event }, 201);
});

function ownEvent(c: Context<Env>): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const event = ownEvent(c);
	if (!event) return problem(404, "Not Found", "No such event");
	return c.json({ event }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const event = ownEvent(c);
	if (!event) return problem(404, "Not Found", "No such event");
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	if (p.data.title !== undefined) event.title = p.data.title;
	if (p.data.capacity !== undefined) event.capacity = p.data.capacity;
	return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const event = events.get(c.req.param("eventId"));
	if (!event) return problem(404, "Not Found", "No such event");
	const sold = ticketCount.get(event.id) ?? 0;
	if (sold >= event.capacity) return problem(422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: p.data.buyerEmail };
	tickets.set(ticket.id, ticket);
	ticketCount.set(event.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
