import { Hono } from "hono";
import type { Context } from "hono";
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

const problem = (c: Context, status: number, title: string, detail?: string) =>
  c.body(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }), status as 400, {
    "Content-Type": "application/problem+json",
  });

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const hashPassword = async (password: string, salt: string) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + password)));

const emailSchema = z.string().trim().min(3).max(254).email();
const passwordSchema = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^A-Za-z0-9]/);
const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email: emailSchema, password: passwordSchema });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const eventSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: emailSchema });

const publicOrganizer = (o: Organizer) => ({ id: o.id, name: o.name, email: o.email });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ data: T } | { error: Response }> {
  let json: unknown;
  try {
    json = JSON.parse(await c.req.text());
  } catch {
    return { error: problem(c, 400, "Bad Request", "Body is not valid JSON") };
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    return { error: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
  }
  return { data: r.data };
}

async function authenticate(c: Context): Promise<string | null> {
  const h = c.req.header("Authorization");
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  const token = m?.[1];
  if (!token) return null;
  try {
    const payload = await verify(token, process.env.JWT_SECRET ?? "", "HS256");
    const sub = payload.sub;
    return typeof sub === "string" && organizers.has(sub) ? sub : null;
  } catch {
    return null;
  }
}

const app = new Hono();

app.post("/api/organizers", async (c) => {
  const b = await readBody(c, signupSchema);
  if ("error" in b) return b.error;
  const email = b.data.email.toLowerCase();
  if (organizerByEmail.has(email)) return problem(c, 409, "Conflict", "Email is already taken");
  const id = crypto.randomUUID();
  const salt = crypto.randomUUID();
  const o = { id, name: b.data.name, email, salt, hash: await hashPassword(b.data.password, salt) };
  organizers.set(id, o);
  organizerByEmail.set(email, id);
  return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
  const b = await readBody(c, loginSchema);
  if ("error" in b) return b.error;
  const id = organizerByEmail.get(b.data.email.trim().toLowerCase());
  const o = id ? organizers.get(id) : undefined;
  if (!o || (await hashPassword(b.data.password, o.salt)) !== o.hash) {
    return problem(c, 401, "Unauthorized", "Invalid email or password");
  }
  const token = await sign(
    { sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 },
    process.env.JWT_SECRET ?? "",
    "HS256",
  );
  return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return problem(c, 401, "Unauthorized");
  const b = await readBody(c, eventSchema);
  if ("error" in b) return b.error;
  if (slugs.has(b.data.slug)) return problem(c, 409, "Conflict", "Slug is already taken");
  const event: Event = { id: crypto.randomUUID(), organizerId: orgId, ...b.data };
  events.set(event.id, event);
  slugs.add(event.slug);
  return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return problem(c, 401, "Unauthorized");
  const e = events.get(c.req.param("id"));
  if (!e || e.organizerId !== orgId) return problem(c, 404, "Not Found", "No such event");
  return c.json({ event: e }, 200);
});

app.patch("/api/events/:id", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return problem(c, 401, "Unauthorized");
  const e = events.get(c.req.param("id"));
  if (!e || e.organizerId !== orgId) return problem(c, 404, "Not Found", "No such event");
  const b = await readBody(c, patchSchema);
  if ("error" in b) return b.error;
  if (b.data.capacity !== undefined && b.data.capacity < (soldCount.get(e.id) ?? 0)) {
    return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets sold");
  }
  if (b.data.title !== undefined) e.title = b.data.title;
  if (b.data.capacity !== undefined) e.capacity = b.data.capacity;
  return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const e = events.get(c.req.param("eventId"));
  if (!e) return problem(c, 404, "Not Found", "No such event");
  const b = await readBody(c, ticketSchema);
  if ("error" in b) return b.error;
  const sold = soldCount.get(e.id) ?? 0;
  if (sold >= e.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: b.data.buyerEmail };
  tickets.set(ticket.id, ticket);
  soldCount.set(e.id, sold + 1);
  return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
