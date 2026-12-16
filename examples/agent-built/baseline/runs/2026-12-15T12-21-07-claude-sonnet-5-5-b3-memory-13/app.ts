import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; title: string; slug: string; capacity: number; organizerId: string };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { hash: string; salt: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

class HttpError extends Error {
  constructor(public status: number, public title: string, public detail?: string) {
    super(title);
  }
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

const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b))
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 10000 },
    key,
    256,
  );
  return hex(bits);
}

const secret = () => process.env.JWT_SECRET ?? "";

const password = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^A-Za-z0-9]/);

const signupSchema = z.object({
  name: z.string().trim().min(1),
  email: z.email(),
  password,
});
const loginSchema = z.object({ email: z.email(), password: z.string() });
const eventSchema = z.object({
  title: z.string().trim().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: z.email() });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, "Bad Request", "Body is not valid JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new HttpError(400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  return r.data;
}

const publicOrg = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

async function auth(c: Context, next: Next) {
  const h = c.req.header("authorization");
  const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
  if (!m || !secret()) throw new HttpError(401, "Unauthorized", "Missing or invalid token");
  let sub: unknown;
  try {
    const payload = await verify(m[1]!, secret(), "HS256");
    sub = payload.sub;
  } catch {
    throw new HttpError(401, "Unauthorized", "Missing or invalid token");
  }
  if (typeof sub !== "string" || !organizers.has(sub)) {
    throw new HttpError(401, "Unauthorized", "Unknown organizer");
  }
  c.set("organizerId", sub);
  await next();
}

const app = new Hono<{ Variables: { organizerId: string } }>();

app.post("/api/organizers", async (c) => {
  const body = await parse(c, signupSchema);
  const email = body.email.toLowerCase();
  if (organizersByEmail.has(email)) throw new HttpError(409, "Conflict", "Email already taken");
  const id = crypto.randomUUID();
  const salt = crypto.randomUUID();
  const org = { id, name: body.name, email, salt, hash: await hashPassword(body.password, salt) };
  organizers.set(id, org);
  organizersByEmail.set(email, id);
  return c.json({ organizer: publicOrg(org) }, 201);
});

app.post("/api/sessions", async (c) => {
  const body = await parse(c, loginSchema);
  const id = organizersByEmail.get(body.email.toLowerCase());
  const org = id ? organizers.get(id) : undefined;
  if (!org || (await hashPassword(body.password, org.salt)) !== org.hash) {
    throw new HttpError(401, "Unauthorized", "Invalid email or password");
  }
  const token = await sign(
    { sub: org.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 },
    secret(),
    "HS256",
  );
  return c.json({ organizer: publicOrg(org), token }, 200);
});

app.post("/api/events", auth, async (c) => {
  const body = await parse(c, eventSchema);
  if (slugs.has(body.slug)) throw new HttpError(409, "Conflict", "Slug already taken");
  const event: Event = {
    id: crypto.randomUUID(),
    title: body.title,
    slug: body.slug,
    capacity: body.capacity,
    organizerId: c.get("organizerId"),
  };
  events.set(event.id, event);
  slugs.add(event.slug);
  tickets.set(event.id, []);
  return c.json({ event }, 201);
});

function ownEvent(c: Context<{ Variables: { organizerId: string } }>): Event {
  const e = events.get(c.req.param("id") ?? "");
  if (!e || e.organizerId !== c.get("organizerId")) throw new HttpError(404, "Not Found", "No such event");
  return e;
}

app.get("/api/events/:id", auth, (c) => c.json({ event: ownEvent(c) }, 200));

app.patch("/api/events/:id", auth, async (c) => {
  const body = await parse(c, patchSchema);
  const e = ownEvent(c);
  if (body.title !== undefined) e.title = body.title;
  if (body.capacity !== undefined) e.capacity = body.capacity;
  return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const body = await parse(c, ticketSchema);
  const e = events.get(c.req.param("eventId"));
  if (!e) throw new HttpError(404, "Not Found", "No such event");
  const list = tickets.get(e.id)!;
  if (list.length >= e.capacity) throw new HttpError(422, "Unprocessable Entity", "Event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
  list.push(ticket);
  return c.json({ ticket }, 201);
});

app.onError((err) => {
  if (err instanceof HttpError) return problem(err.status, err.title, err.detail);
  return problem(500, "Internal Server Error");
});
app.notFound(() => problem(404, "Not Found", "No such route"));

export default app;
