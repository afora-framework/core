import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(b as ArrayBuffer), (x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
    key,
    256,
  );
  return hex(bits);
}

function problem(status: number, title: string, detail?: string): Response {
  const body: Record<string, unknown> = { type: "about:blank", title, status };
  if (detail) body.detail = detail;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

const passwordSchema = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^A-Za-z0-9]/);
const emailSchema = z.string().max(320).email();

const signupSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: emailSchema,
  password: passwordSchema,
});
const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
const eventSchema = z.object({
  title: z.string().trim().min(1).max(300),
  slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

class BadBody extends Error {}

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new BadBody("body is not valid JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadBody(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  }
  return r.data;
}

const secret = () => process.env.JWT_SECRET ?? "";

async function auth(c: Context, next: Next) {
  const h = c.req.header("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return problem(401, "Unauthorized", "missing bearer token");
  try {
    const payload = await verify(m[1]!, secret(), "HS256");
    const sub = payload.sub;
    if (typeof sub !== "string" || !organizers.has(sub)) return problem(401, "Unauthorized", "invalid token");
    c.set("organizerId", sub);
  } catch {
    return problem(401, "Unauthorized", "invalid token");
  }
  await next();
}

const app = new Hono<{ Variables: { organizerId: string } }>();

app.post("/api/organizers", async (c) => {
  const body = await parse(c, signupSchema);
  const email = body.email.toLowerCase();
  const salt = crypto.randomUUID();
  const hash = await hashPassword(body.password, salt);
  if (emailIndex.has(email)) return problem(409, "Conflict", "email is already taken");
  const id = crypto.randomUUID();
  const rec = { id, name: body.name, email, salt, hash };
  organizers.set(id, rec);
  emailIndex.set(email, id);
  return c.json({ organizer: publicOrganizer(rec) }, 201);
});

app.post("/api/sessions", async (c) => {
  const body = await parse(c, loginSchema);
  const id = emailIndex.get(body.email.toLowerCase());
  const rec = id ? organizers.get(id) : undefined;
  const salt = rec?.salt ?? "none";
  const hash = await hashPassword(body.password, salt);
  if (!rec || hash !== rec.hash) return problem(401, "Unauthorized", "invalid email or password");
  const token = await sign(
    { sub: rec.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 },
    secret(),
    "HS256",
  );
  return c.json({ organizer: publicOrganizer(rec), token }, 200);
});

app.post("/api/events", auth, async (c) => {
  const body = await parse(c, eventSchema);
  if (slugs.has(body.slug)) return problem(409, "Conflict", "slug is already taken");
  const event: Event = {
    id: crypto.randomUUID(),
    organizerId: c.get("organizerId"),
    title: body.title,
    slug: body.slug,
    capacity: body.capacity,
  };
  events.set(event.id, event);
  slugs.add(event.slug);
  tickets.set(event.id, []);
  return c.json({ event }, 201);
});

function ownEvent(c: Context<{ Variables: { organizerId: string } }>): Event | undefined {
  const e = events.get(c.req.param("id") ?? "");
  return e && e.organizerId === c.get("organizerId") ? e : undefined;
}

app.get("/api/events/:id", auth, (c) => {
  const e = ownEvent(c);
  if (!e) return problem(404, "Not Found", "no such event");
  return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
  const body = await parse(c, patchSchema);
  const e = ownEvent(c);
  if (!e) return problem(404, "Not Found", "no such event");
  if (body.title !== undefined) e.title = body.title;
  if (body.capacity !== undefined) e.capacity = body.capacity;
  return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const body = await parse(c, ticketSchema);
  const e = events.get(c.req.param("eventId"));
  if (!e) return problem(404, "Not Found", "no such event");
  const list = tickets.get(e.id)!;
  if (list.length >= e.capacity) return problem(422, "Unprocessable Content", "the event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: body.buyerEmail };
  list.push(ticket);
  return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found"));
app.onError((err) => {
  if (err instanceof BadBody) return problem(400, "Bad Request", err.message);
  return problem(500, "Internal Server Error");
});

export default app;
