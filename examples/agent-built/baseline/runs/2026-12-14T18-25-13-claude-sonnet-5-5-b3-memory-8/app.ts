import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizersByEmail = new Map<string, string>();
const events = new Map<string, Event>();
const eventSlugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

function problem(c: Context, status: 400 | 401 | 404 | 409 | 422 | 500, title: string, detail?: string) {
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

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(): Promise<CryptoKey> {
  const secret = process.env.JWT_SECRET ?? "";
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

async function signToken(sub: string): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 86400 })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function verifyToken(token: string): Promise<string | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
    if (!header || header.alg !== "HS256") return null;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(), unb64url(s), enc.encode(`${h}.${p}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(unb64url(p)));
    if (!payload || typeof payload.sub !== "string") return null;
    if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

async function hashPassword(pw: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 50000, hash: "SHA-256" }, key, 256);
  return b64url(new Uint8Array(bits));
}

const password = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/)
  .regex(/[A-Z]/)
  .regex(/[0-9]/)
  .regex(/[^a-zA-Z0-9]/);
const email = z.string().trim().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);

const signupSchema = z.object({ name: z.string().trim().min(1).max(200), email, password });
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
const ticketSchema = z.object({ buyerEmail: email });

async function parse<T extends z.ZodType>(c: Context, schema: T): Promise<{ data: z.infer<T> } | { error: Response }> {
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

async function auth(c: Context): Promise<string | null> {
  const h = c.req.header("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return null;
  const sub = await verifyToken(m[1]!);
  if (!sub || !organizers.has(sub)) return null;
  return sub;
}

const pub = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

const app = new Hono();

app.post("/api/organizers", async (c) => {
  const r = await parse(c, signupSchema);
  if ("error" in r) return r.error;
  const mail = r.data.email.toLowerCase();
  if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "The email is taken");
  const id = crypto.randomUUID();
  const saltBytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const hash = await hashPassword(r.data.password, saltBytes);
  if (organizersByEmail.has(mail)) return problem(c, 409, "Conflict", "The email is taken");
  const o = { id, name: r.data.name, email: mail, salt: b64url(saltBytes), hash };
  organizers.set(id, o);
  organizersByEmail.set(mail, id);
  return c.json({ organizer: pub(o) }, 201);
});

app.post("/api/sessions", async (c) => {
  const r = await parse(c, loginSchema);
  if ("error" in r) return r.error;
  const id = organizersByEmail.get(r.data.email.trim().toLowerCase());
  const o = id ? organizers.get(id) : undefined;
  if (!o) return problem(c, 401, "Unauthorized", "Invalid email or password");
  const hash = await hashPassword(r.data.password, unb64url(o.salt));
  if (hash !== o.hash) return problem(c, 401, "Unauthorized", "Invalid email or password");
  return c.json({ organizer: pub(o), token: await signToken(o.id) }, 200);
});

app.post("/api/events", async (c) => {
  const sub = await auth(c);
  if (!sub) return problem(c, 401, "Unauthorized", "A valid bearer token is required");
  const r = await parse(c, eventSchema);
  if ("error" in r) return r.error;
  if (eventSlugs.has(r.data.slug)) return problem(c, 409, "Conflict", "The slug is taken");
  const ev: Event = { id: crypto.randomUUID(), organizerId: sub, ...r.data };
  events.set(ev.id, ev);
  eventSlugs.add(ev.slug);
  tickets.set(ev.id, []);
  return c.json({ event: ev }, 201);
});

app.get("/api/events/:id", async (c) => {
  const sub = await auth(c);
  if (!sub) return problem(c, 401, "Unauthorized", "A valid bearer token is required");
  const ev = events.get(c.req.param("id"));
  if (!ev || ev.organizerId !== sub) return problem(c, 404, "Not Found", "No such event");
  return c.json({ event: ev }, 200);
});

app.patch("/api/events/:id", async (c) => {
  const sub = await auth(c);
  if (!sub) return problem(c, 401, "Unauthorized", "A valid bearer token is required");
  const r = await parse(c, patchSchema);
  if ("error" in r) return r.error;
  const ev = events.get(c.req.param("id"));
  if (!ev || ev.organizerId !== sub) return problem(c, 404, "Not Found", "No such event");
  const sold = tickets.get(ev.id)?.length ?? 0;
  if (r.data.capacity !== undefined && r.data.capacity < sold) {
    return problem(c, 422, "Unprocessable Entity", "Capacity is below the number of tickets already sold");
  }
  if (r.data.title !== undefined) ev.title = r.data.title;
  if (r.data.capacity !== undefined) ev.capacity = r.data.capacity;
  return c.json({ event: ev }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const r = await parse(c, ticketSchema);
  if ("error" in r) return r.error;
  const ev = events.get(c.req.param("eventId"));
  if (!ev) return problem(c, 404, "Not Found", "No such event");
  const list = tickets.get(ev.id) ?? [];
  if (list.length >= ev.capacity) return problem(c, 422, "Unprocessable Entity", "The event is sold out");
  const t: Ticket = { id: crypto.randomUUID(), eventId: ev.id, buyerEmail: r.data.buyerEmail };
  list.push(t);
  tickets.set(ev.id, list);
  return c.json({ ticket: t }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
