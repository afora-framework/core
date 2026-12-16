import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";

type Organizer = { id: string; name: string; email: string };
type Event = { id: string; organizerId: string; title: string; slug: string; capacity: number };
type Ticket = { id: string; eventId: string; buyerEmail: string };
type Bytes = Uint8Array<ArrayBuffer>;

const organizers = new Map<string, Organizer & { salt: string; hash: string }>();
const emailIndex = new Map<string, string>();
const events = new Map<string, Event>();
const slugs = new Set<string>();
const tickets = new Map<string, Ticket[]>();

const enc = new TextEncoder();

// ---------- helpers ----------
function problem(c: Context, status: number, title: string, detail?: string) {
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
function unb64url(s: string): Bytes {
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not set");
  return s;
}

async function hmacKey(usage: "sign" | "verify") {
  return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function signToken(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({ sub, iat: now, exp: now + 3600 })));
  const data = `${header}.${payload}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(data)));
  return `${data}.${b64url(sig)}`;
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
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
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

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function publicOrganizer(o: Organizer): Organizer {
  return { id: o.id, name: o.name, email: o.email };
}

async function readBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function invalid(c: Context, err?: z.ZodError) {
  const detail = err
    ? err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")
    : "The body must be valid JSON";
  return problem(c, 400, "Invalid input", detail);
}

// ---------- schemas ----------
const email = z.string().trim().max(254).email();
const password = z
  .string()
  .min(7)
  .max(128)
  .refine((v) => /[a-z]/.test(v), "must contain a lowercase letter")
  .refine((v) => /[A-Z]/.test(v), "must contain an uppercase letter")
  .refine((v) => /[0-9]/.test(v), "must contain a digit")
  .refine((v) => /[^A-Za-z0-9]/.test(v), "must contain a symbol");

const signupSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  email,
  password,
});
const loginSchema = z.strictObject({ email: z.string().max(254), password: z.string().max(1000) });
const title = z.string().trim().min(1).max(200);
const capacity = z.number().int().min(1);
const eventSchema = z.strictObject({
  title,
  slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and hyphens").max(200),
  capacity,
});
const patchSchema = z.strictObject({ title: title.optional(), capacity: capacity.optional() });
const ticketSchema = z.strictObject({ buyerEmail: email });

// ---------- app ----------
const app = new Hono();

app.post("/api/organizers", async (c) => {
  const raw = await readBody(c);
  if (raw === undefined) return invalid(c);
  const parsed = signupSchema.safeParse(raw);
  if (!parsed.success) return invalid(c, parsed.error);
  const { name, password: pw } = parsed.data;
  const mail = parsed.data.email.toLowerCase();
  if (emailIndex.has(mail)) return problem(c, 409, "Conflict", "The email is already taken");
  const id = crypto.randomUUID();
  const saltBytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const hash = await hashPassword(pw, saltBytes);
  if (emailIndex.has(mail)) return problem(c, 409, "Conflict", "The email is already taken");
  const org = { id, name, email: mail, salt: b64url(saltBytes), hash };
  organizers.set(id, org);
  emailIndex.set(mail, id);
  return c.json({ organizer: publicOrganizer(org) }, 201);
});

app.post("/api/sessions", async (c) => {
  const raw = await readBody(c);
  if (raw === undefined) return invalid(c);
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) return invalid(c, parsed.error);
  const id = emailIndex.get(parsed.data.email.trim().toLowerCase());
  const org = id ? organizers.get(id) : undefined;
  const salt = org ? unb64url(org.salt) : new Uint8Array(new ArrayBuffer(16));
  const hash = await hashPassword(parsed.data.password, salt);
  if (!org || !safeEqual(hash, org.hash)) {
    return problem(c, 401, "Unauthorized", "Invalid email or password");
  }
  const token = await signToken(org.id);
  return c.json({ organizer: publicOrganizer(org), token }, 200);
});

async function authenticate(c: Context): Promise<string | null> {
  const header = c.req.header("authorization");
  if (!header) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return null;
  const sub = await verifyToken(m[1]!);
  if (!sub || !organizers.has(sub)) return null;
  return sub;
}

const unauthorized = (c: Context) => problem(c, 401, "Unauthorized", "A valid bearer token is required");
const eventNotFound = (c: Context) => problem(c, 404, "Not Found", "No such event");

app.post("/api/events", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return unauthorized(c);
  const raw = await readBody(c);
  if (raw === undefined) return invalid(c);
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return invalid(c, parsed.error);
  if (slugs.has(parsed.data.slug)) return problem(c, 409, "Conflict", "The slug is already taken");
  const event: Event = { id: crypto.randomUUID(), organizerId: orgId, ...parsed.data };
  events.set(event.id, event);
  slugs.add(event.slug);
  tickets.set(event.id, []);
  return c.json({ event }, 201);
});

app.get("/api/events/:id", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return unauthorized(c);
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== orgId) return eventNotFound(c);
  return c.json({ event }, 200);
});

app.patch("/api/events/:id", async (c) => {
  const orgId = await authenticate(c);
  if (!orgId) return unauthorized(c);
  const event = events.get(c.req.param("id"));
  if (!event || event.organizerId !== orgId) return eventNotFound(c);
  const raw = await readBody(c);
  if (raw === undefined) return invalid(c);
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) return invalid(c, parsed.error);
  const sold = tickets.get(event.id)?.length ?? 0;
  if (parsed.data.capacity !== undefined && parsed.data.capacity < sold) {
    return problem(c, 422, "Unprocessable", "Capacity cannot be below the number of tickets sold");
  }
  if (parsed.data.title !== undefined) event.title = parsed.data.title;
  if (parsed.data.capacity !== undefined) event.capacity = parsed.data.capacity;
  return c.json({ event }, 200);
});

app.post("/api/events/:eventId/tickets", async (c) => {
  const event = events.get(c.req.param("eventId"));
  if (!event) return eventNotFound(c);
  const raw = await readBody(c);
  if (raw === undefined) return invalid(c);
  const parsed = ticketSchema.safeParse(raw);
  if (!parsed.success) return invalid(c, parsed.error);
  const list = tickets.get(event.id)!;
  if (list.length >= event.capacity) return problem(c, 422, "Sold out", "The event is sold out");
  const ticket: Ticket = { id: crypto.randomUUID(), eventId: event.id, buyerEmail: parsed.data.buyerEmail };
  list.push(ticket);
  return c.json({ ticket }, 201);
});

app.notFound((c) => problem(c, 404, "Not Found", "No such route"));
app.onError((err, c) => {
  const status = (err as { status?: number }).status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return problem(c, status, "Request error", err.message);
  }
  return problem(c, 500, "Internal Server Error");
});

export default app;
