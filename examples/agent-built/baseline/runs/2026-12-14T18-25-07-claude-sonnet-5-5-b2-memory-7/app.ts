import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type EventT = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const organizerByEmail = new Map<string, string>();
const events = new Map<string, EventT>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(s: string): Bytes {
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(p);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function hmacKey(usage: "sign" | "verify"): Promise<CryptoKey> {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}
async function signToken(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
async function verifyToken(token: string): Promise<string | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    const header = JSON.parse(new TextDecoder().decode(unb64url(h)));
    if (!header || header.alg !== "HS256") return null;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), unb64url(s), enc.encode(`${h}.${p}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(unb64url(p)));
    if (!payload || typeof payload.sub !== "string") return null;
    if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
    if (typeof payload.nbf === "number" && payload.nbf > Date.now() / 1000) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

async function hashPassword(password: string, salt: Bytes): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return b64url(new Uint8Array(bits));
}

function problem(c: Context, status: 400 | 401 | 403 | 404 | 409 | 422 | 500, title: string, detail?: string) {
  const body: { type: string; title: string; status: number; detail?: string } = {
    type: "about:blank",
    title,
    status,
  };
  if (detail) body.detail = detail;
  return c.body(JSON.stringify(body), status, { "content-type": "application/problem+json" });
}

const publicOrganizer = (o: Organizer): Organizer => ({ id: o.id, name: o.name, email: o.email });

async function readBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}
function invalid(c: Context, err: z.ZodError) {
  return problem(c, 400, "Invalid input", err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
}

const password = z
  .string()
  .min(7)
  .max(128)
  .regex(/[a-z]/, "must contain a lowercase letter")
  .regex(/[A-Z]/, "must contain an uppercase letter")
  .regex(/[0-9]/, "must contain a digit")
  .regex(/[^a-zA-Z0-9]/, "must contain a symbol");

const signupSchema = z.strictObject({
  name: z.string().trim().min(1),
  email: z.email(),
  password,
});
const sessionSchema = z.strictObject({ email: z.string(), password: z.string() });
const eventSchema = z.strictObject({
  title: z.string().trim().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens only"),
  capacity: z.number().int().min(1),
});
const patchSchema = z.strictObject({
  title: z.string().trim().min(1).optional(),
  capacity: z.number().int().min(1).optional(),
});
const ticketSchema = z.strictObject({ buyerEmail: z.email() });

const app = new Hono();

app.post("/api/organizers", async (c) => {
  const parsed = signupSchema.safeParse(await readBody(c));
  if (!parsed.success) return invalid(c, parsed.error);
  const { name, password: pw } = parsed.data;
  const email = parsed.data.email.toLowerCase();
  if (organizerByEmail.has(email)) return problem(c, 409, "Conflict", "email already taken");
  const id = crypto.randomUUID();
  const saltBytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const hash = await hashPassword(pw, saltBytes);
  if (organizerByEmail.has(email)) return problem(c, 409, "Conflict", "email already taken");
  const org = { id, name, email, salt: b64url(saltBytes), hash };
  organizers.set(id, org);
  organizerByEmail.set(email, id);
  return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
  const parsed = sessionSchema.safeParse(await readBody(c));
  if (!parsed.success) return invalid(c, parsed.error);
  const id = organizerByEmail.get(parsed.data.email.toLowerCase());
  const org = id ? organizers.get(id) : undefined;
  const salt = org ? unb64url(org.salt) : new Uint8Array(new ArrayBuffer(16));
  const hash = await hashPassword(parsed.data.password, salt);
  if (!org || hash !== org.hash) return problem(c, 401, "Unauthorized", "invalid email or password");
  const token = await signToken(org.id);
  return c.json({ organizer: publicOrganizer(org), token }, 200);
});

async function authenticate(c: Context): Promise<string | null> {
  const h = c.req.header("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
  if (!m) return null;
  const sub = await verifyToken(m[1]!);
  if (!sub || !organizers.has(sub)) return null;
  return sub;
}

app.post("/api/events", async (c) => {
  const uid = await authenticate(c);
  if (!uid) return problem(c, 401, "Unauthorized", "missing or invalid token");
  const parsed = eventSchema.safeParse(await readBody(c));
  if (!parsed.success) return invalid(c, parsed.error);
  if (slugs.has(parsed.data.slug)) return problem(c, 409, "Conflict", "slug already taken");
  const event: EventT = { id: crypto.randomUUID(), organizerId: uid, ...parsed.data };
  events.set(event.id, event);
  slugs.add(event.slug);
  tickets.set(event.id, []);
  return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
  const uid = await authenticate(c);
  if (!uid) return problem(c, 401, "Unauthorized", "missing or invalid token");
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== uid) return problem(c, 404, "Not Found", "no such event");
  return c.json({ event }, 200);
});

app.patch("/api/events/:id", async (c) => {
  const uid = await authenticate(c);
  if (!uid) return problem(c, 401, "Unauthorized", "missing or invalid token");
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== uid) return problem(c, 404, "Not Found", "no such event");
  const parsed = patchSchema.safeParse(await readBody(c));
  if (!parsed.success) return invalid(c, parsed.error);
  if (parsed.data.title !== undefined) event.title = parsed.data.title;
  if (parsed.data.capacity !== undefined) event.capacity = parsed.data.capacity;
  return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const parsed = ticketSchema.safeParse(await readBody(c));
  if (!parsed.success) return invalid(c, parsed.error);
  const event = events.get(c.req.param("eventId"));
  if (!event) return problem(c, 404, "Not Found", "no such event");
  const list = tickets.get(event.id)!;
  if (list.length >= event.capacity) return problem(c, 422, "Sold out", "the event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: parsed.data.buyerEmail };
  list.push(ticket);
  return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "no such route"));
app.onError((_err, c) => problem(c, 500, "Internal Server Error"));

export default app;
