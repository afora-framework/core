import { Hono } from "hono";
import type { Context, Next } from "hono";
import { z } from "zod";
import { scryptSync, randomBytes, timingSafeEqual, createHmac, randomUUID } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Stored = Organizer & { salt: string; hash: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Stored>();
const byEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const app = new Hono();

function problem(c: Context, status: number, title: string, detail?: string) {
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

// ---- passwords
function hashPassword(password: string, salt: string): string {
	return scryptSync(password, salt, 32).toString("hex");
}
const dummySalt = randomBytes(16).toString("hex");
const dummyHash = hashPassword("dummy", dummySalt);
function verifyPassword(password: string, salt: string, hash: string): boolean {
	const a = Buffer.from(hashPassword(password, salt), "hex");
	const b = Buffer.from(hash, "hex");
	return a.length === b.length && timingSafeEqual(a, b);
}

// ---- JWT
const b64u = (s: string | Buffer) => Buffer.from(s).toString("base64url");
function sign(data: string): string {
	return createHmac("sha256", process.env.JWT_SECRET ?? "").update(data).digest("base64url");
}
function makeToken(sub: string): string {
	const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const now = Math.floor(Date.now() / 1000);
	const payload = b64u(JSON.stringify({ sub, iat: now, exp: now + 3600 }));
	return `${header}.${payload}.${sign(`${header}.${payload}`)}`;
}
function verifyToken(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	const expected = Buffer.from(sign(`${h}.${p}`));
	const given = Buffer.from(s);
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString());
		if (header.alg !== "HS256") return null;
		const payload = JSON.parse(Buffer.from(p, "base64url").toString());
		if (typeof payload.sub !== "string") return null;
		if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

async function auth(c: Context, next: Next) {
	const header = c.req.header("authorization") ?? "";
	const m = /^Bearer\s+(\S+)$/i.exec(header);
	const sub = m ? verifyToken(m[1]!) : null;
	if (!sub || !organizers.has(sub)) {
		return problem(c, 401, "Unauthorized", "A valid bearer token is required");
	}
	c.set("organizerId" as never, sub as never);
	await next();
}

// ---- schemas
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const email = z.string().max(254).email();

const signupSchema = z.object({
	name: z.string().trim().min(1).max(200),
	email,
	password,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z
		.string()
		.max(100)
		.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	capacity: z.number().int().min(1).max(10_000_000),
});
const patchSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	capacity: z.number().int().min(1).max(10_000_000).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.infer<T> } | { error: Response }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: problem(c, 400, "Bad Request", "Body is not valid JSON") };
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
		return { error: problem(c, 400, "Bad Request", detail) };
	}
	return { data: r.data };
}

const publicOrganizer = (o: Stored): Organizer => ({ id: o.id, name: o.name, email: o.email });
const publicEvent = (e: Event) => ({ ...e, organizer: { id: e.organizerId } });

// ---- routes
app.post("/api/organizers", async (c) => {
	const p = await parse(c, signupSchema);
	if ("error" in p) return p.error;
	const mail = p.data.email.toLowerCase();
	if (byEmail.has(mail)) return problem(c, 409, "Conflict", "Email is already taken");
	const salt = randomBytes(16).toString("hex");
	const o: Stored = {
		id: randomUUID(),
		name: p.data.name,
		email: mail,
		salt,
		hash: hashPassword(p.data.password, salt),
	};
	organizers.set(o.id, o);
	byEmail.set(mail, o.id);
	return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
	const p = await parse(c, loginSchema);
	if ("error" in p) return p.error;
	const id = byEmail.get(p.data.email.toLowerCase());
	const o = id ? organizers.get(id) : undefined;
	const ok = verifyPassword(p.data.password, o?.salt ?? dummySalt, o?.hash ?? dummyHash);
	if (!o || !ok) return problem(c, 401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: publicOrganizer(o), token: makeToken(o.id) }, 200);
});

app.post("/api/events", auth, async (c) => {
	const p = await parse(c, eventSchema);
	if ("error" in p) return p.error;
	if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
	const e: Event = {
		id: randomUUID(),
		organizerId: c.get("organizerId" as never) as string,
		title: p.data.title,
		slug: p.data.slug,
		capacity: p.data.capacity,
	};
	events.set(e.id, e);
	slugs.add(e.slug);
	tickets.set(e.id, []);
	return c.json({ event: publicEvent(e) }, 201);
});

function ownEvent(c: Context): Event | undefined {
	const e = events.get(c.req.param("id") ?? "");
	return e && e.organizerId === (c.get("organizerId" as never) as string) ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	return c.json({ event: publicEvent(e) });
});

app.patch("/api/events/:id", auth, async (c) => {
	const e = ownEvent(c);
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, patchSchema);
	if ("error" in p) return p.error;
	if (p.data.capacity !== undefined && p.data.capacity < (tickets.get(e.id)?.length ?? 0)) {
		return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
	}
	if (p.data.title !== undefined) e.title = p.data.title;
	if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
	return c.json({ event: publicEvent(e) });
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const e = events.get(c.req.param("eventId") ?? "");
	if (!e) return problem(c, 404, "Not Found", "No such event");
	const p = await parse(c, ticketSchema);
	if ("error" in p) return p.error;
	const list = tickets.get(e.id)!;
	if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail.toLowerCase() };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
