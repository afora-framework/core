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
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 60000 },
		key,
		256,
	);
	return toHex(bits);
}

function problem(status: number, title: string, detail?: string) {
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

const email = z.string().trim().min(3).max(254).email().transform((s) => s.toLowerCase());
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
	slug: z.string().regex(/^[a-z0-9-]+$/).max(200),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.output<T> } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		return { error: problem(400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
	}
	return { data: r.data };
}

const app = new Hono();

async function auth(c: Context, next: Next) {
	const h = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(.+)$/i.exec(h);
	const secret = process.env.JWT_SECRET;
	if (!m || !secret) return problem(401, "Unauthorized", "Missing or invalid token");
	try {
		const payload = await verify(m[1]!, secret, "HS256");
		const sub = payload.sub;
		if (typeof sub !== "string" || !organizers.has(sub)) {
			return problem(401, "Unauthorized", "Invalid token");
		}
		c.set("organizerId" as never, sub as never);
	} catch {
		return problem(401, "Unauthorized", "Invalid token");
	}
	await next();
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const { name, email: em, password: pw } = p.data;
	if (organizersByEmail.has(em)) return problem(409, "Conflict", "Email is already taken");
	const id = crypto.randomUUID();
	const salt = crypto.randomUUID();
	organizersByEmail.set(em, id);
	const hash = await hashPassword(pw, salt);
	const o = { id, name, email: em, salt, hash };
	organizers.set(id, o);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const id = organizersByEmail.get(p.data.email.trim().toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const hash = await hashPassword(p.data.password, o?.salt ?? "none");
	if (!o || hash !== o.hash) return problem(401, "Unauthorized", "Invalid email or password");
	const secret = process.env.JWT_SECRET ?? "";
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 3600 }, secret, "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

const ownEvent = (c: Context): Event | undefined => {
	const e = events.get(c.req.param("id") ?? "");
	if (!e || e.organizerId !== (c.get("organizerId" as never) as string)) return undefined;
	return e;
};

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(409, "Conflict", "Slug is already taken");
	const event: Event = {
		id: crypto.randomUUID(),
		organizerId: c.get("organizerId" as never) as string,
		title: p.data.title,
		slug: p.data.slug,
		capacity: p.data.capacity,
	};
	slugs.add(event.slug);
	events.set(event.id, event);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	const e = ownEvent(c);
	if (!e) return problem(404, "Not Found", "No such event");
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(404, "Not Found", "No such event");
	const sold = soldCount.get(e.id) ?? 0;
	if (sold >= e.capacity) return problem(422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
	tickets.set(ticket.id, ticket);
	soldCount.set(e.id, sold + 1);
	return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
