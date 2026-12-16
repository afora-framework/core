import { Hono } from "hono";
import type { Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const secret = () => process.env.JWT_SECRET ?? "";

function hashPassword(pw: string): string {
	const salt = randomBytes(16);
	return salt.toString("hex") + ":" + scryptSync(pw, salt, 32).toString("hex");
}
function checkPassword(pw: string, stored: string): boolean {
	const [s = "", h = ""] = stored.split(":");
	const a = scryptSync(pw, Buffer.from(s, "hex"), 32);
	return timingSafeEqual(a, Buffer.from(h, "hex"));
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

function problem(_c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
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

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().max(320).email();

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/),
	capacity: z.number().int().min(1),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { ok: false, res: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { ok: false, res: problem(c, 400, "Bad Request", detail) };
	}
	return { ok: true, data: r.data };
}

async function authenticate(c: Context): Promise<string | null> {
	const h = c.req.header("authorization");
	if (!h) return null;
	const m = /^Bearer\s+(\S+)$/i.exec(h);
	const tok = m?.[1];
	if (!tok) return null;
	try {
		const payload = await verify(tok, secret(), "HS256");
		if (typeof payload.sub !== "string") return null;
		return organizers.has(payload.sub) ? payload.sub : null;
	} catch {
		return null;
	}
}

const app = new Hono();

app.onError((_err, c) => problem(c, 500, "Internal Server Error"));
app.notFound((c) => problem(c, 404, "Not Found"));

app.post("/api/organizers", async (c) => {
	const b = await readBody(c, signupSchema);
	if (!b.ok) return b.res;
	const mail = b.data.email.toLowerCase();
	if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const o = { id: randomUUID(), name: b.data.name, email: mail, passwordHash: hashPassword(b.data.password) };
	organizers.set(o.id, o);
	organizersByEmail.set(mail, o.id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const b = await readBody(c, loginSchema);
	if (!b.ok) return b.res;
	const id = organizersByEmail.get(b.data.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	if (!o || !checkPassword(b.data.password, o.passwordHash)) {
		return problem(c, 401, "Unauthorized", "Invalid email or password");
	}
	const now = Math.floor(Date.now() / 1000);
	const token = await sign({ sub: o.id, iat: now, exp: now + 86400 }, secret(), "HS256");
	return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthorized");
	const b = await readBody(c, eventSchema);
	if (!b.ok) return b.res;
	if (slugs.has(b.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const e: Event = { id: randomUUID(), organizerId: uid, ...b.data };
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return c.json({ event: e }, 201);
});

app.get("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthorized");
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== uid) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const uid = await authenticate(c);
	if (!uid) return problem(c, 401, "Unauthorized");
	const b = await readBody(c, patchSchema);
	if (!b.ok) return b.res;
	const e = events.get(c.req.param("id"));
	if (!e || e.organizerId !== uid) return problem(c, 404, "Not Found", "No such event");
	if (b.data.title !== undefined) e.title = b.data.title;
	if (b.data.capacity !== undefined) e.capacity = b.data.capacity;
	return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const b = await readBody(c, ticketSchema);
	if (!b.ok) return b.res;
	const e = events.get(c.req.param("eventId"));
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const list = tickets.get(e.id) ?? [];
	if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: e.id, buyerEmail: b.data.buyerEmail };
	list.push(t);
	tickets.set(e.id, list);
	return c.json({ ticket: t }, 201);
});

export default app;
