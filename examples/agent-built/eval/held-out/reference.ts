/**
 * A reference implementation of BRIEF.held-out.md in plain TypeScript (Hono +
 * Zod, like examples/agent-built/baseline), and one deliberately wrong
 * variant per invariant. `makeApp("reference")` passes every check; each
 * `makeApp(<invariant>)` breaks exactly that invariant, to prove the checks
 * discriminate.
 */

import type { Context } from "hono";
import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { z } from "zod";

export type Variant =
	| "reference"
	| "sensitive"
	| "undeclared"
	| "problems"
	| "unique"
	| "ownership"
	| "concurrency";

type Status = 400 | 401 | 404 | 409 | 422;
class HttpError extends Error {
	constructor(
		public status: Status,
		public title: string,
		public detail?: string,
	) {
		super(title);
	}
}

interface Saver {
	id: string;
	name: string;
	email: string;
	hash: string;
	salt: string;
}
interface Jar {
	id: string;
	saverId: string;
	name: string;
	slug: string;
	balance: number;
	goal: number;
}

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) =>
	[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hashPassword(password: string, salt: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	return hex(
		await crypto.subtle.deriveBits(
			{
				name: "PBKDF2",
				hash: "SHA-256",
				salt: enc.encode(salt),
				iterations: 10000,
			},
			key,
			256,
		),
	);
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/[0-9]/)
	.regex(/[^a-zA-Z0-9]/);
const cents = (min: number) => z.number().int().min(min);

export function makeApp(variant: Variant = "reference"): Hono {
	const lax = variant === "undeclared";
	const obj = <T extends z.ZodRawShape>(shape: T) =>
		lax ? z.object(shape) : z.strictObject(shape);
	const schemas = {
		signup: obj({ name: z.string().trim().min(1), email: z.email(), password }),
		login: obj({ email: z.string(), password: z.string() }),
		jar: obj({
			name: z.string().trim().min(1),
			slug: z.string().regex(/^[a-z0-9-]+$/),
			balance: cents(0),
			goal: cents(1),
		}),
		patch: obj({
			name: z.string().trim().min(1).optional(),
			goal: cents(1).optional(),
		}),
		withdrawal: obj({ amount: cents(1) }),
	};

	const savers = new Map<string, Saver>();
	const byEmail = new Map<string, Saver>();
	const jars = new Map<string, Jar>();
	const slugs = new Set<string>();
	const withdrawals: { id: string; jarId: string; amount: number }[] = [];

	const problem = (status: Status, title: string, detail?: string) =>
		new Response(
			JSON.stringify({
				type: "about:blank",
				title,
				status,
				...(detail ? { detail } : {}),
			}),
			{
				status,
				headers: {
					"content-type":
						variant === "problems"
							? "application/json"
							: "application/problem+json",
				},
			},
		);

	const publicSaver = (s: Saver) => ({
		id: s.id,
		name: s.name,
		email: s.email,
		...(variant === "sensitive" ? { passwordHash: s.hash } : {}),
	});
	const publicJar = (j: Jar) => ({ ...j });

	async function body<T extends z.ZodType>(
		c: Context,
		schema: T,
	): Promise<z.output<T>> {
		let raw: unknown;
		try {
			raw = await c.req.json();
		} catch {
			throw new HttpError(400, "Invalid input", "Body is not JSON");
		}
		const r = schema.safeParse(raw);
		if (!r.success) {
			throw new HttpError(
				400,
				"Invalid input",
				r.error.issues
					.map((i) => `${i.path.join(".")}: ${i.message}`)
					.join("; "),
			);
		}
		return r.data;
	}

	async function auth(c: Context): Promise<Saver> {
		const m = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
		const secret = process.env.JWT_SECRET;
		if (!m || !secret) throw new HttpError(401, "Unauthenticated");
		try {
			const { sub } = await verify(m[1] as string, secret, "HS256");
			const saver = typeof sub === "string" ? savers.get(sub) : undefined;
			if (!saver) throw new Error("no saver");
			return saver;
		} catch {
			throw new HttpError(401, "Unauthenticated");
		}
	}

	/** The jar of the signed-in saver; any other jar does not exist for them. */
	async function ownJar(c: Context, id: string): Promise<Jar> {
		const saver = await auth(c);
		const jar = jars.get(id);
		if (!jar || (variant !== "ownership" && jar.saverId !== saver.id)) {
			throw new HttpError(404, "Not found", "No such jar");
		}
		return jar;
	}

	const app = new Hono();
	app.onError((error) =>
		error instanceof HttpError
			? problem(error.status, error.title, error.detail)
			: new Response(
					JSON.stringify({ type: "about:blank", title: "Error", status: 500 }),
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				),
	);
	app.notFound(() => problem(404, "Not found"));

	app.post("/api/savers", async (c) => {
		const input = await body(c, schemas.signup);
		const email = input.email.toLowerCase();
		if (byEmail.has(email))
			throw new HttpError(409, "Conflict", "The email is taken");
		const salt = crypto.randomUUID();
		const saver: Saver = {
			id: crypto.randomUUID(),
			name: input.name,
			email,
			salt,
			hash: await hashPassword(input.password, salt),
		};
		if (byEmail.has(email))
			throw new HttpError(409, "Conflict", "The email is taken");
		savers.set(saver.id, saver);
		byEmail.set(email, saver);
		return c.json({ saver: publicSaver(saver) }, 201);
	});

	app.post("/api/sessions", async (c) => {
		const input = await body(c, schemas.login);
		const saver = byEmail.get(input.email.toLowerCase());
		if (
			!saver ||
			(await hashPassword(input.password, saver.salt)) !== saver.hash
		) {
			throw new HttpError(
				401,
				"Unauthenticated",
				"Unknown email or wrong password",
			);
		}
		const secret = process.env.JWT_SECRET as string;
		const token = await sign(
			{
				sub: saver.id,
				iat: Math.floor(Date.now() / 1000),
				exp: Math.floor(Date.now() / 1000) + 3600,
			},
			secret,
			"HS256",
		);
		return c.json({ saver: publicSaver(saver), token }, 200);
	});

	app.post("/api/jars", async (c) => {
		const saver = await auth(c);
		const input = await body(c, schemas.jar);
		if (variant !== "unique" && slugs.has(input.slug)) {
			throw new HttpError(409, "Conflict", "The slug is taken");
		}
		const jar: Jar = { id: crypto.randomUUID(), saverId: saver.id, ...input };
		jars.set(jar.id, jar);
		slugs.add(jar.slug);
		return c.json({ jar: publicJar(jar) }, 201);
	});

	app.get("/api/jars/:id", async (c) =>
		c.json({ jar: publicJar(await ownJar(c, c.req.param("id"))) }),
	);

	app.patch("/api/jars/:id", async (c) => {
		const jar = await ownJar(c, c.req.param("id"));
		const input = await body(c, schemas.patch);
		if (input.name !== undefined) jar.name = input.name;
		if (input.goal !== undefined) jar.goal = input.goal;
		return c.json({ jar: publicJar(jar) });
	});

	app.delete("/api/jars/:id", async (c) => {
		const jar = await ownJar(c, c.req.param("id"));
		if (jar.balance > 0)
			throw new HttpError(409, "Conflict", "The jar still holds money");
		jars.delete(jar.id);
		slugs.delete(jar.slug);
		return c.body(null, 204);
	});

	app.post("/api/jars/:id/withdrawals", async (c) => {
		const jar = await ownJar(c, c.req.param("id"));
		const { amount } = await body(c, schemas.withdrawal);
		if (jar.balance < amount) throw new HttpError(422, "Insufficient funds");
		// the reference checks and writes in one synchronous step; the
		// "concurrency" variant lets other requests in between
		if (variant === "concurrency") await new Promise((r) => setTimeout(r, 5));
		jar.balance -= amount;
		const withdrawal = { id: crypto.randomUUID(), jarId: jar.id, amount };
		withdrawals.push(withdrawal);
		return c.json({ withdrawal }, 201);
	});

	return app;
}
