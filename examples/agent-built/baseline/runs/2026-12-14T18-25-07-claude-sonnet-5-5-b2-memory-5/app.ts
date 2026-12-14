import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const organizerByEmail = new Map<string, string>();
const passwords = new Map<string, { salt: Buffer; hash: Buffer }>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

class ApiError extends Error {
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
	if (detail !== undefined) body.detail = detail;
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/problem+json" },
	});
}

// ---- JWT (HS256) ----
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function secret(): string {
	const s = process.env.JWT_SECRET;
	if (!s) throw new Error("JWT_SECRET is not set");
	return s;
}

function sign(sub: string): string {
	const now = Math.floor(Date.now() / 1000);
	const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64u(JSON.stringify({ sub, iat: now, exp: now + 3600 }));
	const sig = createHmac("sha256", secret()).update(`${head}.${payload}`).digest();
	return `${head}.${payload}.${b64u(sig)}`;
}

function verify(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [h, p, s] = parts as [string, string, string];
	try {
		const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
		if (!header || header.alg !== "HS256") return null;
		const expected = createHmac("sha256", secret()).update(`${h}.${p}`).digest();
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
	const m = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
	if (!m) throw new ApiError(401, "Unauthenticated", "A bearer token is required");
	const sub = verify(m[1]!);
	const org = sub ? organizers.get(sub) : undefined;
	if (!org) throw new ApiError(401, "Unauthenticated", "Invalid token");
	return org;
}

// ---- validation ----
async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		throw new ApiError(400, "Invalid input", "Body is not valid JSON");
	}
	const r = schema.safeParse(raw);
	if (!r.success) {
		throw new ApiError(
			400,
			"Invalid input",
			r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
		);
	}
	return r.data;
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/, "needs a lowercase letter")
	.regex(/[A-Z]/, "needs an uppercase letter")
	.regex(/[0-9]/, "needs a digit")
	.regex(/[^A-Za-z0-9]/, "needs a symbol");

const signupSchema = z.strictObject({
	name: z.string().trim().min(1),
	email: z.string().trim().email(),
	password,
});
const loginSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
	title: z.string().trim().min(1),
	slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only"),
	capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
	title: z.string().trim().min(1).optional(),
	capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.string().trim().email() });

function hashPassword(pw: string, salt: Buffer): Buffer {
	return scryptSync(pw, salt, 32);
}

// ---- app ----
const app = new Hono();

app.post("/api/organizers", async (c) => {
	const body = await parse(c, signupSchema);
	const email = body.email.toLowerCase();
	if (organizerByEmail.has(email)) throw new ApiError(409, "Conflict", "Email already taken");
	const org: Organizer = { id: randomUUID(), name: body.name, email };
	const salt = randomBytes(16);
	organizers.set(org.id, org);
	organizerByEmail.set(email, org.id);
	passwords.set(org.id, { salt, hash: hashPassword(body.password, salt) });
	return c.json({ organizer: org }, 201);
});

app.post("/api/sessions", async (c) => {
	const body = await parse(c, loginSchema);
	const id = organizerByEmail.get(body.email.trim().toLowerCase());
	const org = id ? organizers.get(id) : undefined;
	const cred = id ? passwords.get(id) : undefined;
	if (!org || !cred) throw new ApiError(401, "Unauthorized", "Invalid email or password");
	const h = hashPassword(body.password, cred.salt);
	if (!timingSafeEqual(h, cred.hash)) throw new ApiError(401, "Unauthorized", "Invalid email or password");
	return c.json({ organizer: org, token: sign(org.id) }, 200);
});

app.post("/api/events", async (c) => {
	const org = authenticate(c);
	const body = await parse(c, eventSchema);
	if (slugs.has(body.slug)) throw new ApiError(409, "Conflict", "Slug already taken");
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

function ownedEvent(c: Context, org: Organizer): Event {
	const ev = events.get(c.req.param("id") ?? "");
	if (!ev || ev.organizerId !== org.id) throw new ApiError(404, "Not found", "No such event");
	return ev;
}

app.get("/api/events/:id", (c) => {
	const org = authenticate(c);
	return c.json({ event: ownedEvent(c, org) }, 200);
});

app.patch("/api/events/:id", async (c) => {
	const org = authenticate(c);
	const ev = ownedEvent(c, org);
	const body = await parse(c, patchSchema);
	if (body.capacity !== undefined && body.capacity < (tickets.get(ev.id)?.length ?? 0)) {
		throw new ApiError(422, "Capacity below sold tickets", "Capacity cannot be lower than tickets already sold");
	}
	if (body.title !== undefined) ev.title = body.title;
	if (body.capacity !== undefined) ev.capacity = body.capacity;
	return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
	const ev = events.get(c.req.param("eventId") ?? "");
	if (!ev) throw new ApiError(404, "Not found", "No such event");
	const body = await parse(c, ticketSchema);
	const list = tickets.get(ev.id)!;
	if (list.length >= ev.capacity) throw new ApiError(422, "Sold out", "The event is sold out");
	const t: Ticket = { id: randomUUID(), eventId: ev.id, buyerEmail: body.buyerEmail };
	list.push(t);
	return c.json({ ticket: t }, 201);
});

app.notFound(() => problem(404, "Not found"));
app.onError((err) => {
	if (err instanceof ApiError) return problem(err.status, err.title, err.detail);
	return problem(500, "Internal server error");
});

export default app;
