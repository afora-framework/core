import { Hono } from "hono";
import type { Context, Next } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";
import { randomBytes, scryptSync, timingSafeEqual, randomUUID } from "node:crypto";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizerByEmail = new Map<string, string>();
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

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

const hashPassword = (password: string, salt: string) =>
  scryptSync(password, salt, 32).toString("hex");

const password = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^a-zA-Z0-9]/);

const signupSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().email(),
  password,
});
const loginSchema = z.object({ email: z.string().trim().min(1), password: z.string().min(1) });
const eventSchema = z.object({
  title: z.string().trim().min(1),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  capacity: z.number().int().min(1),
});
const patchSchema = z.object({
  title: z.string().trim().min(1).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.object({ buyerEmail: z.string().trim().email() });

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<{ data: T } | { error: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { error: problem(c, 400, "Bad Request", "The body is not valid JSON") };
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const detail = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    return { error: problem(c, 400, "Bad Request", detail) };
  }
  return { data: r.data };
}

async function auth(c: Context, next: Next) {
  const h = c.req.header("Authorization");
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  if (!m) return problem(c, 401, "Unauthorized", "Missing or malformed token");
  try {
    const payload = await verify(m[1]!, process.env.JWT_SECRET ?? "", "HS256");
    const sub = payload.sub;
    if (typeof sub !== "string" || !organizers.has(sub)) {
      return problem(c, 401, "Unauthorized", "Invalid token");
    }
    c.set("organizerId" as never, sub as never);
  } catch {
    return problem(c, 401, "Unauthorized", "Invalid token");
  }
  await next();
}

app.post("/api/organizers", async (c) => {
  const p = await parse(c, signupSchema);
  if ("error" in p) return p.error;
  const email = p.data.email.toLowerCase();
  if (organizerByEmail.has(email)) return problem(c, 409, "Conflict", "The email is taken");
  const salt = randomBytes(16).toString("hex");
  const o = {
    id: randomUUID(),
    name: p.data.name,
    email,
    salt,
    hash: hashPassword(p.data.password, salt),
  };
  organizers.set(o.id, o);
  organizerByEmail.set(email, o.id);
  return c.json({ organizer: publicOrganizer(o) }, 201);
});

app.post("/api/sessions", async (c) => {
  const p = await parse(c, loginSchema);
  if ("error" in p) return p.error;
  const id = organizerByEmail.get(p.data.email.toLowerCase());
  const o = id ? organizers.get(id) : undefined;
  if (!o) return problem(c, 401, "Unauthorized", "Invalid credentials");
  const a = Buffer.from(hashPassword(p.data.password, o.salt), "hex");
  const b = Buffer.from(o.hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return problem(c, 401, "Unauthorized", "Invalid credentials");
  }
  const token = await sign(
    { sub: o.id, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 },
    process.env.JWT_SECRET ?? "",
    "HS256",
  );
  return c.json({ organizer: publicOrganizer(o), token }, 200);
});

app.post("/api/events", auth, async (c) => {
  const p = await parse(c, eventSchema);
  if ("error" in p) return p.error;
  if (slugs.has(p.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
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
  return c.json({ event: e }, 201);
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
  if (p.data.title !== undefined) e.title = p.data.title;
  if (p.data.capacity !== undefined) e.capacity = p.data.capacity;
  return c.json({ event: e }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const p = await parse(c, ticketSchema);
  if ("error" in p) return p.error;
  const e = events.get(c.req.param("eventId"));
  if (!e) return problem(c, 404, "Not Found", "No such event");
  const list = tickets.get(e.id)!;
  if (list.length >= e.capacity) return problem(c, 422, "Unprocessable Content", "The event is sold out");
  const t: Ticket = { id: randomUUID(), eventId: e.id, buyerEmail: p.data.buyerEmail.toLowerCase() };
  list.push(t);
  return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((err, c) => problem(c, 500, "Internal Server Error", err instanceof Error ? undefined : undefined));

export default app;
