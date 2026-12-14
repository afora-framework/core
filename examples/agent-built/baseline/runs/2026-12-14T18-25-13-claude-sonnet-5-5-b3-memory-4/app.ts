import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer>();
const credentials = new Map<string, { salt: string; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets: Ticket[] = [];

const enc = new TextEncoder();

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 50000, hash: "SHA-256" },
    key,
    256,
  );
  return Buffer.from(new Uint8Array(bits)).toString("hex");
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

const password = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^a-zA-Z0-9]/);
const email = z.string().trim().toLowerCase().pipe(z.email());

const signupSchema = z.object({ name: z.string().trim().min(1), email, password });
const loginSchema = z.object({ email: z.string().trim().toLowerCase(), password: z.string() });
const eventSchema = z.object({
  title: z.string().trim().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return problem(400, "Bad Request", "The body is not valid JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    return problem(400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  return r.data;
}

const secret = () => process.env.JWT_SECRET ?? "";

type Env = { Variables: { organizerId: string } };
const app = new Hono<Env>();

const auth = async (c: Context<Env>, next: Next) => {
  const header = c.req.header("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  if (!m) return problem(401, "Unauthorized", "Missing or malformed token");
  try {
    const payload = await verify(m[1]!, secret(), "HS256");
    const sub = payload.sub;
    if (typeof sub !== "string" || !organizers.has(sub)) return problem(401, "Unauthorized", "Invalid token");
    c.set("organizerId", sub);
  } catch {
    return problem(401, "Unauthorized", "Invalid token");
  }
  await next();
};

app.post("/api/organizers", async (c) => {
  const body = await parse(c, signupSchema);
  if (body instanceof Response) return body;
  if (organizerByEmail.has(body.email)) return problem(409, "Conflict", "The email is taken");
  const id = crypto.randomUUID();
  const organizer: Organizer = { id, name: body.name, email: body.email };
  const salt = crypto.randomUUID();
  organizers.set(id, organizer);
  organizerByEmail.set(body.email, id);
  credentials.set(id, { salt, hash: await hashPassword(body.password, salt) });
  return c.json({ organizer }, 201);
});

app.post("/api/sessions", async (c) => {
  const body = await parse(c, loginSchema);
  if (body instanceof Response) return body;
  const id = organizerByEmail.get(body.email);
  const cred = id ? credentials.get(id) : undefined;
  if (!id || !cred) return problem(401, "Unauthorized", "Invalid credentials");
  if ((await hashPassword(body.password, cred.salt)) !== cred.hash) {
    return problem(401, "Unauthorized", "Invalid credentials");
  }
  const now = Math.floor(Date.now() / 1000);
  const token = await sign({ sub: id, iat: now, exp: now + 86400 }, secret(), "HS256");
  return c.json({ organizer: organizers.get(id)!, token }, 200);
});

app.post("/api/events", auth, async (c) => {
  const body = await parse(c, eventSchema);
  if (body instanceof Response) return body;
  if (slugs.has(body.slug)) return problem(409, "Conflict", "The slug is taken");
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

const own = (c: Context<Env>): Event | undefined => {
  const e = events.get(c.req.param("id") ?? "");
  return e && e.organizerId === c.get("organizerId") ? e : undefined;
};

app.get("/api/events/:id", auth, (c) => {
  const event = own(c);
  if (!event) return problem(404, "Not Found", "No such event");
  return c.json({ event }, 200);
});

app.patch("/api/events/:id", auth, async (c) => {
  const event = own(c);
  if (!event) return problem(404, "Not Found", "No such event");
  const body = await parse(c, patchSchema);
  if (body instanceof Response) return body;
  if (body.title !== undefined) event.title = body.title;
  if (body.capacity !== undefined) event.capacity = body.capacity;
  return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const body = await parse(c, ticketSchema);
  if (body instanceof Response) return body;
  const event = events.get(c.req.param("eventId"));
  if (!event) return problem(404, "Not Found", "No such event");
  const sold = tickets.filter((t) => t.eventId === event.id).length;
  if (sold >= event.capacity) return problem(422, "Unprocessable Content", "The event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: body.buyerEmail };
  tickets.push(ticket);
  return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
