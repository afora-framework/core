import { Hono, type Context } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket>();
const soldCount = new Map<string, number>();

const problem = (status: number, title: string, detail?: string) =>
  new Response(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const hashPassword = async (password: string, salt: string) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + password)));

const passwordSchema = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^a-zA-Z0-9]/);
const emailSchema = z.string().trim().max(254).email();

const signupSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: emailSchema,
  password: passwordSchema,
});
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(100),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.infer<T> } | { error: Response }> {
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

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

async function authenticate(c: Context): Promise<string | null> {
  const h = c.req.header("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return null;
  try {
    const secret = process.env.JWT_SECRET ?? "";
    const payload = await verify(m[1]!, secret, "HS256");
    const sub = payload.sub;
    if (typeof sub !== "string" || !organizers.has(sub)) return null;
    return sub;
  } catch {
    return null;
  }
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
  const p = await parse(c, signupSchema);
  if ("error" in p) return p.error;
  const { name, password } = p.data;
  const email = p.data.email.toLowerCase();
  if (organizerByEmail.has(email)) return problem(409, "Conflict", "Email is already taken");
  const id = crypto.randomUUID();
  const salt = crypto.randomUUID();
  const rec = { id, name, email, salt, hash: await hashPassword(password, salt) };
  organizers.set(id, rec);
  organizerByEmail.set(email, id);
  return c.json({ organizer: publicOrganizer(rec) }, 201);
});

app.post("/api/sessions", async (c) => {
  const p = await parse(c, loginSchema);
  if ("error" in p) return p.error;
  const id = organizerByEmail.get(p.data.email.trim().toLowerCase());
  const rec = id ? organizers.get(id) : undefined;
  if (!rec || (await hashPassword(p.data.password, rec.salt)) !== rec.hash) {
    return problem(401, "Unauthorized", "Invalid email or password");
  }
  const now = Math.floor(Date.now() / 1000);
  const token = await sign({ sub: rec.id, iat: now, exp: now + 3600 * 24 }, process.env.JWT_SECRET ?? "", "HS256");
  return c.json({ organizer: publicOrganizer(rec), token }, 200);
});

app.post("/api/events", async (c) => {
  const owner = await authenticate(c);
  if (!owner) return problem(401, "Unauthorized", "Missing or invalid token");
  const p = await parse(c, eventSchema);
  if ("error" in p) return p.error;
  if (slugs.has(p.data.slug)) return problem(409, "Conflict", "Slug is already taken");
  const event: Event = { id: crypto.randomUUID(), organizerId: owner, ...p.data };
  events.set(event.id, event);
  slugs.add(event.slug);
  soldCount.set(event.id, 0);
  return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
  const owner = await authenticate(c);
  if (!owner) return problem(401, "Unauthorized", "Missing or invalid token");
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== owner) return problem(404, "Not Found", "No such event");
  return c.json({ event }, 200);
});

app.patch("/api/events/:id", async (c) => {
  const owner = await authenticate(c);
  if (!owner) return problem(401, "Unauthorized", "Missing or invalid token");
  const p = await parse(c, patchSchema);
  if ("error" in p) return p.error;
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== owner) return problem(404, "Not Found", "No such event");
  if (p.data.capacity !== undefined && p.data.capacity < (soldCount.get(event.id) ?? 0)) {
    return problem(422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
  }
  if (p.data.title !== undefined) event.title = p.data.title;
  if (p.data.capacity !== undefined) event.capacity = p.data.capacity;
  return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const p = await parse(c, ticketSchema);
  if ("error" in p) return p.error;
  const event = events.get(c.req.param("eventId"));
  if (!event) return problem(404, "Not Found", "No such event");
  const sold = soldCount.get(event.id) ?? 0;
  if (sold >= event.capacity) return problem(422, "Unprocessable Entity", "The event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: p.data.buyerEmail };
  tickets.set(ticket.id, ticket);
  soldCount.set(event.id, sold + 1);
  return c.json({ ticket }, 201);
});

app.notFound(() => problem(404, "Not Found", "No such route"));
app.onError(() => problem(500, "Internal Server Error"));

export default app;
