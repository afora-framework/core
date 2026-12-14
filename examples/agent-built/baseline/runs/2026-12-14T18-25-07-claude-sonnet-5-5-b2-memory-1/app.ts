import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const organizerByEmail = new Map<string, string>();
const passwordHashes = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

// ---------- problems ----------
class HttpProblem extends Error {
	constructor(
		public status: 400 | 401 | 403 | 404 | 409 | 422 | 500,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

function problem(c: Context, status: number, title: string, detail?: string) {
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

// ---------- passwords ----------
function hashPassword(password: string): string {
	const salt = randomBytes(16);
	const hash = scryptSync(password, salt, 32);
	return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
	const [saltHex, hashHex] = stored.split(":");
	const expected = Buffer.from(hashHex ?? "", "hex");
	const actual = scryptSync(password, Buffer.from(saltHex ?? "", "hex"), expected.length || 32);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const DUMMY_HASH = hashPassword(randomUUID());

// ---------- JWT (HS256) ----------
function b64url(input: Buffer | string): string {
	return Buffer.from(input).toString("base64url");
}

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

function sign(data: string): Buffer {
	return createHmac("sha256", secret()).update(data).digest();
}

function createToken(sub: string): string {
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64url(JSON.stringify({ sub, iat: now, exp: now + 3600 }));
	const sig = b64url(sign(`${header}.${payload}`));
	return `${header}.${payload}.${sig}`;
}

function verifyToken(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
		if (!header || header.alg !== "HS256") return null;
		const expected = sign(`${h}.${p}`);
		const given = Buffer.from(s, "base64url");
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
		const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
		if (!payload || typeof payload.sub !== "string") return null;
		if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
		if (typeof payload.nbf === "number" && payload.nbf > Math.floor(Date.now() / 1000)) return null;
		return payload.sub;
	} catch {
		return null;
	}
}

function authenticate(c: Context): Organizer {
	const header = c.req.header("authorization");
	const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
	if (!match) throw new HttpProblem(401, "Unauthorized", "A bearer token is required");
	const sub = verifyToken(match[1]!);
	const organizer = sub ? organizers.get(sub) : undefined;
	if (!organizer) throw new HttpProblem(401, "Unauthorized", "Invalid or expired token");
	return organizer;
}

// ---------- schemas ----------
const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "must contain a lowercase letter")
	.regex(/[A-Z]/, "must contain an uppercase letter")
	.regex(/[0-9]/, "must contain a digit")
	.regex(/[^a-zA-Z0-9]/, "must contain a symbol");

const organizerSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: z.email(),
	password,
});
const sessionSchema = z.strictObject({
	email: z.string().min(1),
	password: z.string().min(1),
});
const capacity = z.number().int().min(1);
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase letters, digits and hyphens"),
	capacity,
});
const eventPatchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: capacity.optional(),
});
const ticketSchema = z.strictObject({
	buyerEmail: z.email(),
});

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new HttpProblem(400, "Bad Request", "Body must be valid JSON");
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		const detail = result.error.issues
			.map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
			.join("; ");
		throw new HttpProblem(400, "Bad Request", detail);
	}
	return result.data;
}

function ownedEvent(id: string, owner: Organizer): Event {
	const event = events.get(id);
	if (!event || event.organizerId !== owner.id) {
		throw new HttpProblem(404, "Not Found", "No such event");
	}
	return event;
}

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, organizerSchema);
	const key = body.email.toLowerCase();
	if (organizerByEmail.has(key)) throw new HttpProblem(409, "Conflict", "Email already taken");
	const organizer: Organizer = { id: randomUUID(), name: body.name, email: body.email };
	organizers.set(organizer.id, organizer);
	organizerByEmail.set(key, organizer.id);
	passwordHashes.set(organizer.id, hashPassword(body.password));
	return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, sessionSchema);
	const id = organizerByEmail.get(body.email.toLowerCase());
	const stored = id ? passwordHashes.get(id) : undefined;
	const ok = verifyPassword(body.password, stored ?? DUMMY_HASH);
	if (!id || !stored || !ok) throw new HttpProblem(401, "Unauthorized", "Invalid email or password");
	const organizer = organizers.get(id)!;
	return c.json({ organizer, token: createToken(id) }, 200);
});

app.post("/api/events", async (c) => {
	const owner = authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new HttpProblem(409, "Conflict", "Slug already taken");
	const event: Event = {
		id: randomUUID(),
		organizerId: owner.id,
		title: body.title,
		slug: body.slug,
		capacity: body.capacity,
	};
	events.set(event.id, event);
	slugs.add(event.slug);
	tickets.set(event.id, []);
	return c.json({ event }, 201);
});

app.get("/api/events/:id", (c) => {
	const owner = authenticate(c);
	return c.json({ event: ownedEvent(c.req.param("id"), owner) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const owner = authenticate(c);
	const event = ownedEvent(c.req.param("id"), owner);
	const body = await parse(c, eventPatchSchema);
	if (body.title !== undefined) event.title = body.title;
	if (body.capacity !== undefined) event.capacity = body.capacity;
	return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const event = events.get(c.req.param("eventId"));
	if (!event) {
		// still reject malformed bodies consistently only when the event exists
		throw new HttpProblem(404, "Not Found", "No such event");
	}
	const body = await parse(c, ticketSchema);
	const sold = tickets.get(event.id)!;
	if (sold.length >= event.capacity) throw new HttpProblem(422, "Unprocessable Entity", "The event is sold out");
	const ticket: Ticket = { id: randomUUID(), eventId: event.id, buyerEmail: body.buyerEmail };
	sold.push(ticket);
	return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));

app.onError((err, c) => {
	if (err instanceof HttpProblem) return problem(c, err.status, err.title, err.detail);
	return problem(c, 500, "Internal Server Error");
});

export default app;
