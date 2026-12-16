import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { hash: string; salt: string }>();
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 50000 },
    key,
    256,
  );
  return toHex(bits);
}

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422, title: string, detail?: string) {
  const body: { type: string; title: string; status: number; detail?: string } = {
    type: "about:blank",
    title,
    status,
  };
  if (detail) body.detail = detail;
  return c.body(JSON.stringify(body), status, { "Content-Type": "application/problem+json" });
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
  title: z.string().trim().min(1).max(300),
  slug: z.string().min(1).max(200).regex(/^[a-z0-9-]+$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  capacity: z.number().int().min(1).optional(),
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
    return { error: problem(c, 400, "Bad Request", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) };
  }
  return { data: r.data };
}

const app = new Hono();

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });
const secret = () => process.env.JWT_SECRET ?? "";

async function auth(c: Context, next: Next) {
  const h = c.req.header("Authorization");
  const token = h?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return problem(c, 401, "Unauthorized", "Missing or malformed bearer token");
  try {
    const payload = await verify(token, secret(), "HS256");
    const id = payload.sub;
    if (typeof id !== "string" || !organizers.has(id)) return problem(c, 401, "Unauthorized", "Invalid token");
    c.set("organizerId" as never, id as never);
  } catch {
    return problem(c, 401, "Unauthorized", "Invalid token");
  }
  await next();
}

app.post("/api/organizers", async (c) => {
  const p = await parse(c, signupSchema);
  if ("error" in p) return p.error;
  const { name, password: pw } = p.data;
  const mail = p.data.email.toLowerCase();
  if (emailIndex.has(mail)) return problem(c, 409, "Conflict", "Email already taken");
  const id = crypto.randomUUID();
  emailIndex.set(mail, id);
  const salt = crypto.randomUUID();
  const hash = await hashPassword(pw, salt);
  const o = { id, name, email: mail, hash, salt };
  organizers.set(id, o);
  return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
  const p = await parse(c, loginSchema);
  if ("error" in p) return p.error;
  const id = emailIndex.get(p.data.email.toLowerCase());
  const o = id ? organizers.get(id) : undefined;
  const hash = await hashPassword(p.data.password, o?.salt ?? "none");
  if (!o || hash !== o.hash) return problem(c, 401, "Unauthorized", "Invalid email or password");
  const token = await sign({ sub: o.id, iat: Math.floor(Date.now() / 1000) }, secret(), "HS256");
  return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
  const p = await parse(c, eventSchema);
  if ("error" in p) return p.error;
  if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "Slug already taken");
  slugs.add(p.data.slug);
  const event: Event = {
    id: crypto.randomUUID(),
    organizerId: c.get("organizerId" as never) as string,
    title: p.data.title,
    slug: p.data.slug,
    capacity: p.data.capacity,
  };
  events.set(event.id, event);
  tickets.set(event.id, []);
  return c.json({ event }, 201);
});

function ownEvent(c: Context): Event | undefined {
  const e = events.get(c.req.param("id") ?? "");
  if (!e || e.organizerId !== (c.get("organizerId" as never) as string)) return undefined;
  return e;
}

app.get("/api/events/:id", auth, (c) => {
  const e = ownEvent(c);
  if (!e) return problem(c, 404, "Not Found", "No such event");
  return c.json({ event: e }, 200);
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
  return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const p = await parse(c, ticketSchema);
  if ("error" in p) return p.error;
  const e = events.get(c.req.param("eventId") ?? "");
  if (!e) return problem(c, 404, "Not Found", "No such event");
  const list = tickets.get(e.id)!;
  if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Entity", "Event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail };
  list.push(ticket);
  return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found"));
app.onError((err, c) => problem(c, 400, "Bad Request", err.message));

export default app;
