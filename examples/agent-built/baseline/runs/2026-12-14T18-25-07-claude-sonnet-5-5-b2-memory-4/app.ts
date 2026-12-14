import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHmac } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { passwordHash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

class HttpError extends Error {
	constructor(
		public status: number,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(status: number, title: string, detail?: string): Response {
	const body: Record<string, unknown> = { type: "about:blank", title, status };
	if (detail) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---------- passwords ----------
function hashPassword(pw: string): string {
	const salt = randomBytes(16);
	const h = scryptSync(pw, salt, 32);
	return `${salt.toString("hex")}:${h.toString("hex")}`;
}
function verifyPassword(pw: string, stored: string): boolean {
	const [s, h] = stored.split(":");
	const expected = Buffer.from(h!, "hex");
	const actual = scryptSync(pw, Buffer.from(s!, "hex"), 32);
	return timingSafeEqual(expected, actual);
}
const DUMMY_HASH = hashPassword("Dummy#Password1");

// ---------- JWT ----------
function b64url(input: Buffer | string): string {
	return Buffer.from(input).toString("base64url");
}
function sign(data: string, secret: string): Buffer {
	return createHmac("sha256", secret).update(data).digest();
}
function getSecret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}
function createToken(sub: string): string {
	const now = Math.floor(Date.now() / 1000);
	const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64url(JSON.stringify({ sub, iat: now, exp: now + 3600 }));
	const data = `${head}.${payload}`;
	return `${data}.${b64url(sign(data, getSecret()))}`;
}
function verifyToken(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
		if (!header || header.alg !== "HS256") return null;
		const expected = sign(`${h}.${p}`, getSecret());
		const actual = Buffer.from(s, "base64url");
		if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
		const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Date.now() / 1000) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

function authenticate(c: Context): Organizer & { passwordHash: string } {
	const header = c.req.header("authorization");
	const m = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
	if (!m) throw new HttpError(401, "Unauthorized", "A bearer token is required");
	const sub = verifyToken(m[1]!);
	if (!sub) throw new HttpError(401, "Unauthorized", "Invalid or expired token");
	const org = organizers.get(sub);
	if (!org) throw new HttpError(401, "Unauthorized", "Unknown organizer");
	return org;
}

// ---------- schemas ----------
const emailSchema = z.string().trim().toLowerCase().pipe(z.email());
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
	password: z.string().min(1).max(1000),
});
const titleSchema = z.string().trim().min(1).max(300);
const capacitySchema = z.number().int().min(1);
const createEventSchema = z.strictObject({
	title: titleSchema,
	slug: z.string().regex(/^[a-z0-9-]+$/).max(200),
	capacity: capacitySchema,
});
const patchEventSchema = z.strictObject({
	title: titleSchema.optional(),
	capacity: capacitySchema.optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: emailSchema });

async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpError(400, "Bad Request", "Body must be valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		const detail = r.error.issues
			.map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
			.join("; ");
		throw new HttpError(400, "Bad Request", detail);
	}
	return r.data;
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

function ownedEvent(c: Context, org: Organizer): Event {
	const ev = events.get(c.req.param("id") ?? "");
	if (!ev || ev.organizerId !== org.id) throw new HttpError(404, "Not Found", "No such event");
	return ev;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parseBody(c, signupSchema);
	if (organizerByEmail.has(body.email)) throw new HttpError(409, "Conflict", "Email is already taken");
	const org = {
		id: randomUUID(),
		name: body.name,
		email: body.email,
		passwordHash: hashPassword(body.password),
	};
	organizers.set(org.id, org);
	organizerByEmail.set(org.email, org.id);
	return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parseBody(c, loginSchema);
	const id = organizerByEmail.get(body.email);
	const org = id ? organizers.get(id) : undefined;
	const ok = verifyPassword(body.password, org ? org.passwordHash : DUMMY_HASH);
	if (!org || !ok) throw new HttpError(401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: publicOrganizer(org), token: createToken(org.id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = authenticate(c);
	const body = await parseBody(c, createEventSchema);
	if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "Slug is already taken");
	const ev: Event = {
		id: randomUUID(),
		organizerId: org.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(ev.id, ev);
	slugs.add(ev.slug);
	tickets.set(ev.id, []);
	return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", (c) => {
	const org = authenticate(c);
	return c.json({ event: ownedEvent(c, org) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = authenticate(c);
	const ev = ownedEvent(c, org);
	const body = await parseBody(c, patchEventSchema);
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) throw new HttpError(404, "Not Found", "No such event");
	const body = await parseBody(c, ticketSchema);
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new HttpError(422, "Unprocessable Entity", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError((err) => {
	if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal Server Error");
});

export default app;
